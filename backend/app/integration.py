"""EduSimu v1 business operations. No DB write lock is held during remote I/O."""

import hmac
import uuid
from urllib.parse import quote, urlsplit

from sqlalchemy import inspect, select

from .auth import CAMPUS_EPOCH as EPOCH
from .auth import campus_epoch_cookie, campus_epoch_revoked, revoke, revoke_campus_epoch, revoked, verified_token
from .database import settings
from .integration_identity import (
    campus_principal_tag,
    credentials,
    current,
    extract_campus_epoch_tag,
    frozen,
    resolve,
)
from .integration_protocol import (
    APP,
    CAMPUS_REOPEN,
    Denied,
    begin,
    enabled,
    env,
    flag,
    jcs,
    local_key,
    matches,
    now,
    one,
    opaque,
    origin,
    pair,
    parse,
    prf,
    remote,
    require,
    sha,
    sql,
    validate,
)
from .integration_resources import Catalogue, context
from .models import Animation, User

PROOF = "campus_handoff_proof_"
FLOW = "campus_flow_edusimu"
PREFIX = "/edusimu"
PLAYER = PREFIX + "/animations/"


def cookies(request):
    result = {}
    for line in request.headers.getlist("cookie"):
        for part in line.split(";"):
            name, sep, value = part.lstrip().partition("=")
            if name.strip() in (EPOCH, FLOW) or name.startswith(PROOF):
                require(name == name.strip(), "invalid_request")
                require(
                    sep and name not in result
                    and (matches("Opaque", value) or (name == EPOCH and extract_campus_epoch_tag(value))),
                    "invalid_request",
                )
                require(
                    not name.startswith(PROOF) or matches("Uuid", name[len(PROOF) :]), "invalid_request"
                )
                result[name] = value
    return result


def cookie(response, name, value="", age=0, *, secure=False):
    response.set_cookie(
        name,
        value,
        path=PREFIX if name == FLOW else "/",
        httponly=True,
        samesite="lax",
        secure=secure or env("PUBLIC_ORIGIN").startswith("https://"),
        max_age=age,
    )


def gateway_peer(request):
    # Uvicorn must preserve the socket peer. X-Forwarded-For describes the browser.
    base = urlsplit(env("PUBLIC_ORIGIN"))
    return (
        flag("CAMPUS_BRIDGE")
        and request.client
        and request.client.host in ("127.0.0.1", "::1")
        and request.headers.getlist("host") == [base.netloc]
        and request.headers.getlist("x-forwarded-prefix") == [PREFIX]
    )


def gateway(request):
    return gateway_peer(request) and request.headers.getlist("origin") == [env("PUBLIC_ORIGIN")]


def clear_login(db, request, response, epoch=None):
    secure = request.url.scheme == "https"
    previous = campus_epoch_cookie(request)
    if epoch is None or previous != epoch:
        if len(request.headers.getlist("authorization")) == 1:
            revoke(db, credentials(request))
        if extract_campus_epoch_tag(previous) or matches("Opaque", previous):
            revoke_campus_epoch(db, previous)
    # A stale or malformed Cookie must never block a fresh login or logout.
    proofs = set()
    flows = set()
    for line in request.headers.getlist("cookie"):
        for part in line.split(";"):
            name, _, value = part.strip().partition("=")
            if name.startswith(PROOF) and matches("Uuid", name[len(PROOF) :]):
                proofs.add(name)
            elif name == FLOW and matches("Opaque", value):
                flows.add(value)
    for name in sorted(proofs):
        cookie(response, name, secure=secure)
    cookie(response, EPOCH, epoch or "", None if epoch else 0, secure=secure)
    cookie(response, FLOW, secure=secure)
    if flows and inspect(db.connection()).has_table("integration_flow"):
        for value in flows:
            sql(db, "DELETE FROM integration_flow WHERE browser_hash=:b", b=sha(value))
    for k in ("edusimu_oidc_state", "edusimu_oidc_verifier", "edusimu_oidc_resume"):
        response.delete_cookie(
            k, path="/", httponly=True, samesite="lax",
            secure=secure or env("PUBLIC_ORIGIN").startswith("https://"),
        )


def cleanup(db):
    t = now()
    sql(db, "DELETE FROM integration_nonce WHERE expires_ms<=:t", t=t)
    sql(db, "DELETE FROM integration_flow WHERE expires_ms<=:t", t=t)
    sql(
        db,
        "UPDATE integration_nav SET create_json=NULL WHERE create_json IS NOT NULL AND issued_ms<=:t",
        t=t - 300000,
    )
    sql(
        db,
        "UPDATE integration_nav SET path='',target_key='',parent_id=NULL WHERE path<>'' AND expires_ms<=:t",
        t=t,
    )
    sql(
        db,
        """UPDATE integration_handoff SET proof_hash=NULL,epoch_hash=NULL,proof_expires_ms=NULL,payload_json=NULL
               WHERE payload_json IS NOT NULL AND expires_ms<=:t""",
        t=t,
    )
    sql(
        db,
        """UPDATE integration_handoff SET result_json=NULL,return_path=NULL
            WHERE return_path IS NOT NULL AND nav_expires_ms<=:t""",
        t=t,
    )
    for table in ("integration_nav", "integration_handoff"):
        sql(db, f"DELETE FROM {table} WHERE issued_ms<=:t", t=t - 86400000)


def ready(peer):
    try:
        pair(peer)
        local_key()
        origin(env(peer.upper() + "_BASE_URL"), True)
        return True
    except Denied:
        return False


def config(db, request):
    jwt = credentials(request)
    require(jwt and not revoked(db, jwt), "login_required")
    user = db.scalar(select(User).where(User.username == jwt.username, User.is_active.is_(True)))
    require(user and jwt.local_user_id in (None, user.id), "login_required")
    result = dict(
        enabled=False, practice=False, recommendations=False, ask=False, receipts=False, auto_expand=False
    )
    if not enabled():
        return result
    try:
        p = current(db, request)
    except Denied:
        return result
    row = one(db, "SELECT auto_expand FROM integration_preference WHERE user_key=:u", u=p.key)
    result.update(
        enabled=True,
        auto_expand=bool(row and row.auto_expand),
        receipts=flag("RECEIPTS"),
        recommendations=flag("RECOMMENDATIONS") and flag("HANDOFF") and ready("hsp"),
        ask=flag("HANDOFF") and ready("studyagent"),
    )
    return result


def questions(item):
    v = dict(
        school_id=env("SCHOOL_ID"),
        subject="physics",
        codes=item["card"]["codes"],
        terms=item["terms"],
        candidates=[],
    )
    reply = remote("hsp", "questions/search", jcs(validate("Search", v)).encode(), "Questions")
    return reply["questions"]


def recommend(db, request, v):
    require(enabled() and flag("RECOMMENDATIONS") and ready("hsp"), "disabled")
    current(db, request)
    ref = validate("ESRef", v["source"])
    require(ref["quiz_key"] is None)
    item = Catalogue(db).get(ref["animation_id"])
    db.rollback()
    try:
        cards = questions(item)
    except Denied:
        cards = []
    return dict(questions=cards, animations=[])


def nav_row(db, nav):
    src = one(db, "SELECT * FROM integration_nav WHERE nav_id=:nav", nav=nav)
    dst = one(db, "SELECT * FROM integration_handoff WHERE nav_id=:nav", nav=nav)
    require(bool(src) != bool(dst), "not_found")
    if src:
        require(src.expires_ms > now() and src.path, "flow_expired")
        return src, src.path, src.expires_ms, True
    require(dst.consumed_ms is not None and dst.result_json and dst.nav_expires_ms > now(), "flow_expired")
    return dst, parse(dst.result_json)["path"], dst.nav_expires_ms, False


def player_id(path):
    require(path.startswith(PLAYER))
    return int(path.split("#")[0][len(PLAYER) :])


def navigation(db, request, nav):
    p = current(db, request, False)
    row, path, expiry, out = nav_row(db, nav)
    require(frozen(db, row, False).key == p.key, "identity_mismatch")
    Catalogue(db).get(player_id(path))
    return dict(return_to=path if out else row.return_path, expires_at=expiry)


def open_link(db, request, response, v):
    ref = validate("ESRef", v["source"])
    target = v["target"]
    dest = target["app"]
    require(enabled() and flag("HANDOFF") and ready(dest), "disabled")
    require(dest != "hsp" or (flag("RECOMMENDATIONS") and ref["quiz_key"] is None), "disabled")
    v.setdefault("parent_id", None)
    if dest == "studyagent":
        v.setdefault("parameters", {})
    digest = sha(jcs(v))
    p = current(db, request)
    uid = p.key
    prior = one(
        db,
        "SELECT input_hash FROM integration_nav WHERE user_key=:k AND request_id=:rid",
        k=uid,
        rid=v["request_id"],
    )
    require(not prior or prior.input_hash == digest, "idempotency_conflict")
    item = Catalogue(db).get(ref["animation_id"])
    version = item["card"]["version"]
    db.rollback()
    if dest == "hsp":
        require(
            any(
                card["question_id"] == target["question_id"] and card["version"] == target["version"]
                for card in questions(item)
            ),
            "version_changed",
        )
    values = cookies(request)
    epoch = values.get(EPOCH)
    begin(db)
    p = current(db, request)
    require(p.key == uid, "identity_mismatch")
    item = Catalogue(db).get(ref["animation_id"], version)
    if v["parent_id"]:
        parent, path, _, out = nav_row(db, v["parent_id"])
        require(
            not out and frozen(db, parent).key == uid and path == v["return_to"].split("#")[0], "not_found"
        )
    if dest == "studyagent":
        ctx = context(db, p.user.id, item, ref, v["parameters"])
    else:
        ctx = None
    row = one(
        db,
        "SELECT * FROM integration_nav WHERE user_key=:k AND request_id=:rid",
        k=uid,
        rid=v["request_id"],
    )
    proof = None
    if row:
        require(row.input_hash == digest, "idempotency_conflict")
        require(row.create_json and now() < row.issued_ms + 300000, "handoff_expired")
        require(
            frozen(db, row).key == p.key
            and parse(row.identity_json)["integration_auth"] == p.identity["integration_auth"],
            "identity_mismatch",
        )
        raw = row.create_json
        create = parse(raw)
        nav = row.nav_id
        require(ctx == create["context"], "version_changed")
        if create["proof_hash"]:
            require(gateway(request) and epoch and sha(epoch) == create["epoch_hash"], "identity_mismatch")
            proof = prf(local_key(), "proof-v1", APP, dest, nav, row.issued_ms, sha(epoch))
            require(hmac.compare_digest(sha(proof), create["proof_hash"]), "identity_mismatch")
    else:
        nav = str(uuid.uuid4())
        issued = now()
        if (
            gateway(request)
            and epoch
            and p.identity["integration_auth"] == "campus"
            and sum(k.startswith(PROOF) for k in values) < 5
        ):
            proof = prf(local_key(), "proof-v1", APP, dest, nav, issued, sha(epoch))
        create = dict(
            v=1,
            request_id=nav,
            nav_id=nav,
            source_app=APP,
            subject="physics",
            source=ref,
            target=target,
            identity=p.identity,
            issued_ms=issued,
            return_to=v["return_to"],
            context=ctx,
            proof_hash=sha(proof) if proof else None,
            epoch_hash=sha(epoch) if proof else None,
            proof_expires_ms=issued + 120000 if proof else None,
        )
        raw = jcs(validate("Create", create))
        sql(
            db,
            """INSERT INTO integration_nav(nav_id,user_key,request_id,identity_json,input_hash,path,parent_id,
                target_key,create_json,issued_ms,expires_ms) VALUES(:nav,:uid,:rid,:identity,:digest,:path,:parent,
                :target,:raw,:issued,:expiry)""",
            nav=nav,
            uid=uid,
            rid=v["request_id"],
            identity=jcs(p.identity),
            digest=digest,
            path=v["return_to"],
            parent=v["parent_id"],
            target=jcs(target),
            raw=raw,
            issued=issued,
            expiry=issued + 7200000,
        )
    db.commit()
    result = remote(dest, "handoffs", raw.encode(), "Created")
    require(result["expires_at"] == create["issued_ms"] + 300000, "upstream_error")
    require(now() < result["expires_at"], "handoff_expired")
    target_path = (
        "/studyagent/student?"
        if dest == "studyagent"
        else "/physics/app?start_question=" + target["question_id"] + "&"
    )
    url = (
        env("PUBLIC_ORIGIN")
        + target_path
        + "handoff_id="
        + result["handoff_id"]
        + "&nav_id="
        + nav
        + "&return_to="
        + quote(v["return_to"], safe="")
    )
    if proof:
        age = min(120, (create["proof_expires_ms"] - now()) // 1000)
        if age > 0:
            cookie(response, PROOF + nav, proof, age)
    return dict(url=url, nav_id=nav, expires_at=result["expires_at"])


def ticket_id(row):
    return prf(
        local_key(),
        "ticket-v1",
        row.source_app,
        APP,
        row.request_id,
        row.nav_id,
        row.issued_ms,
        row.body_hash,
    )


def create_ticket(db, source, v, raw):
    require(enabled() and flag("HANDOFF") and flag("RECOMMENDATIONS"), "disabled")
    require(source == v["source_app"] and v["target"]["app"] == APP, "service_denied")
    require(jcs(v).encode() == raw, "invalid_request")
    require(v["identity"]["school_id"] == env("SCHOOL_ID"), "identity_unbound")
    digest = sha(raw)
    begin(db)

    def lookup():
        return one(
            db,
            "SELECT * FROM integration_handoff WHERE source_app=:source AND request_id=:rid"
            + (" FOR UPDATE" if db.get_bind().dialect.name == "postgresql" else ""),
            source=source,
            rid=v["request_id"],
        )

    row = lookup()
    if row:
        require(row.body_hash == digest, "idempotency_conflict")
        require(row.consumed_ms is None, "handoff_used")
        require(row.expires_ms > now(), "handoff_expired")
        frozen(db, row)
    else:
        p = resolve(db, v["identity"])
        issued = v["issued_ms"]
        require(issued <= now() + 60000, "clock_skew")
        require(issued + 300000 > now(), "handoff_expired")
        nav = v["nav_id"]
        token = prf(local_key(), "ticket-v1", source, APP, v["request_id"], nav, issued, digest)
        sql(
            db,
            """INSERT INTO integration_handoff(ticket_hash,source_app,request_id,body_hash,user_key,
                nav_id,payload_json,issued_ms,expires_ms,proof_hash,epoch_hash,proof_expires_ms,identity_json,
                return_path,nav_expires_ms) VALUES(:hash,:source,:rid,:digest,:uid,:nav,:payload,:issued,:expires,
                :proof,:epoch,:pexp,:identity,:path,:nexp) ON CONFLICT DO NOTHING""",
            hash=sha(token),
            source=source,
            rid=v["request_id"],
            digest=digest,
            uid=p.key,
            nav=nav,
            payload=raw.decode(),
            issued=issued,
            expires=issued + 300000,
            proof=v["proof_hash"],
            epoch=v["epoch_hash"],
            pexp=v["proof_expires_ms"],
            identity=jcs(v["identity"]),
            path=v["return_to"],
            nexp=issued + 7200000,
        )
        row = lookup()
        require(row and row.body_hash == digest, "idempotency_conflict")
    Catalogue(db).get(v["target"]["animation_id"], v["target"]["version"])
    token = ticket_id(row)
    require(hmac.compare_digest(sha(token), row.ticket_hash), "handoff_used")
    db.commit()
    return dict(handoff_id=token, expires_at=row.expires_ms)


def valid_proof(db, request, values, row):
    if not gateway(request) or not row.proof_hash or row.proof_expires_ms <= now():
        return False
    epoch = values.get(EPOCH)
    proof = values.get(PROOF + row.nav_id)
    if not epoch or not proof:
        return False
    identity = parse(row.identity_json)
    if identity["integration_auth"] != "campus":
        return False
    tag = extract_campus_epoch_tag(epoch)
    if tag and tag != campus_principal_tag(identity["campus_school_id"], identity["campus_external_id"]):
        return False
    a = hmac.compare_digest(sha(proof), row.proof_hash)
    digest = sha(epoch)
    return a and hmac.compare_digest(digest, row.epoch_hash) and not campus_epoch_revoked(db, digest)


def consume(db, request, response, token, v):
    values = cookies(request)
    require(matches("Opaque", token))
    begin(db)
    key = sha(token)
    row = one(
        db,
        "SELECT * FROM integration_handoff WHERE ticket_hash=:key"
        + (" FOR UPDATE" if db.get_bind().dialect.name == "postgresql" else ""),
        key=key,
    )
    require(row, "not_found")
    identity = parse(row.identity_json)
    recovery_message = (
        CAMPUS_REOPEN if identity["integration_auth"] == "campus" and not identity["expected_subject"] else None
    )
    nav = row.nav_id
    require(v["nav_id"] == nav and v["return_to"] == row.return_path, "handoff_used")
    replay = row.consumed_ms is not None
    digest = sha(jcs(v))
    if replay:
        require(
            row.consume_hash == digest and row.consumed_ms + 300000 > now() and row.result_json,
            "handoff_used",
        )
        result = parse(row.result_json)
        path = result["path"]
        version = None
    else:
        if row.expires_ms <= now() or not row.payload_json:
            raise Denied("handoff_expired", message=recovery_message)
        require(enabled() and flag("HANDOFF"), "disabled")
        target = parse(row.payload_json)["target"]
        path = PLAYER + str(target["animation_id"])
        version = target["version"]
    require(v["target_path"] == path, "invalid_request")
    p = frozen(db, row, not replay)
    Catalogue(db).get(player_id(path), version)
    try:
        actor = current(db, request, False)
    except Denied:
        actor = None
    exchange = not actor or actor.key != p.key
    if exchange and (replay or not valid_proof(db, request, values, row)):
        code = "identity_mismatch" if actor else "login_required"
        if identity["expected_subject"] and settings.oidc_enabled:
            resume = make_flow(
                db,
                request,
                response,
                path,
                identity,
                nav,
                None,
                None if replay else key,
                None if replay else row.return_path,
                row.consumed_ms + 300000 if replay else row.expires_ms,
            )
            db.commit()
            raise Denied(code, resume)
        raise Denied(code, message=recovery_message)
    cookie(response, PROOF + nav)
    if replay:
        db.commit()
        return result
    result = dict(path=path, nav_id=nav, return_to=row.return_path, session=None)
    fields = dict(t=now(), key=key, digest=digest, result=jcs(result))
    clause = ""
    if exchange:
        clause = " AND proof_hash=:proof AND epoch_hash=:epoch AND proof_expires_ms>:t"
        fields.update(proof=row.proof_hash, epoch=row.epoch_hash)
    changed = sql(
        db,
        """UPDATE integration_handoff SET consumed_ms=:t,consume_id=nav_id,consume_hash=:digest,
        result_json=:result,payload_json=NULL,proof_hash=NULL,epoch_hash=NULL,proof_expires_ms=NULL
        WHERE ticket_hash=:key AND consumed_ms IS NULL AND expires_ms>:t"""
        + clause,
        **fields,
    )
    require(changed.rowcount == 1, "handoff_used")
    if exchange:
        revoke(db, credentials(request))
        jwt = verified_token(
            p.user, "campus", scid=identity["campus_school_id"], external_id=identity["campus_external_id"],
            campus_epoch=values[EPOCH],
        )
    db.commit()
    if exchange:
        result["session"] = dict(app=APP, token=jwt)
    return result


def make_flow(
    db,
    request,
    response,
    path,
    identity=None,
    nav=None,
    back=None,
    ticket=None,
    return_to=None,
    expires=None,
):
    require(settings.oidc_enabled and env("PUBLIC_ORIGIN"), "login_required")
    values = cookies(request)
    browser = values.get(FLOW) or opaque()
    b = sha(browser)
    target = sha(jcs([path, ticket, nav, back]))
    t = now()
    sql(db, "DELETE FROM integration_flow WHERE expires_ms<=:t", t=t)
    row = one(db, "SELECT * FROM integration_flow WHERE browser_hash=:b AND target_hash=:h", b=b, h=target)
    require(not row or (not row.used_ms and not row.interactive_used), "state_invalid")
    if row:
        expires = min(row.expires_ms, expires or row.expires_ms)
    end = min(expires or t + 300000, t + 300000)
    require(end > t, "flow_expired")
    data = validate(
        "Flow",
        dict(
            target_path=path,
            return_to=return_to,
            nav_id=nav,
            back_id=back,
            ticket_hash=ticket,
            identity=identity,
            nonce=opaque(),
        ),
    )
    handle = opaque()
    sql(
        db,
        """INSERT INTO integration_flow(resume_hash,browser_hash,target_hash,flow_json,expires_ms)
        VALUES(:r,:b,:h,:f,:e) ON CONFLICT(browser_hash,target_hash) DO UPDATE SET
        resume_hash=excluded.resume_hash,state_hash=NULL,flow_json=excluded.flow_json,expires_ms=excluded.expires_ms""",
        r=sha(handle),
        b=b,
        h=target,
        f=jcs(data),
        e=end,
    )
    cookie(response, FLOW, browser, 300)
    return handle


def resume(db, request, response, v):
    path = v["target_path"]
    aid = player_id(path)
    begin(db)
    try:
        actor = current(db, request, False)
    except Denied:
        actor = None
    nav, back = v["nav_id"], v["back_id"]
    identity = expiry = None
    if nav or back:
        row, location, expiry, out = nav_row(db, nav or back)
        require(out == bool(back) and location == path, "not_found")
        p = frozen(db, row, False)
        require(not actor or actor.key != p.key, "invalid_transition")
        identity = parse(row.identity_json)
        require(identity["expected_subject"], "identity_unbound")
        Catalogue(db).get(aid)
    else:
        require(not actor, "invalid_transition")
        require(
            db.scalar(select(Animation.id).where(Animation.id == aid, Animation.is_published.is_(True))),
            "not_found",
        )
    handle = make_flow(db, request, response, path, identity, nav, back, expires=expiry)
    db.commit()
    return dict(resume=handle)
