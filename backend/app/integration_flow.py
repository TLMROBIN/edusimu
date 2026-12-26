"""Browser-bound recovery. The login endpoint never accepts a destination URL."""

import hmac
from urllib.parse import quote

from .auth import verified_token
from .database import settings
from .integration import FLOW, PLAYER, cookies, nav_row, player_id, ticket_id
from .integration_identity import evidence, frozen, resolve
from .integration_protocol import (
    begin,
    env,
    jcs,
    matches,
    now,
    one,
    opaque,
    parse,
    require,
    sha,
    sql,
)
from .integration_resources import Catalogue
from .oidc import create_login_state


def browser_hash(request):
    value = cookies(request).get(FLOW)
    require(value, "state_invalid")
    return sha(value)


def start(db, request, resume, interactive):
    require(
        matches("Opaque", resume)
        and settings.oidc_enabled
        and settings.oidc_client_id == "edusimu"
        and settings.oidc_redirect_uri == env("PUBLIC_ORIGIN") + "/edusimu/api/auth/oidc/callback",
        "state_invalid",
    )
    begin(db)
    row = one(
        db,
        "SELECT * FROM integration_flow WHERE resume_hash=:r AND browser_hash=:b",
        r=sha(resume),
        b=browser_hash(request),
    )
    require(row and row.expires_ms > now(), "flow_expired")
    require(row.used_ms is None and not row.interactive_used and not row.state_hash, "state_invalid")
    if row.silent_used and not interactive:
        db.rollback()
        return None
    require(bool(row.silent_used) == interactive, "state_invalid")
    flow = parse(row.flow_json)
    flow["nonce"] = opaque()
    state = create_login_state(nonce=flow["nonce"], prompt="login" if interactive else "none")
    field = "interactive_used" if interactive else "silent_used"
    changed = sql(
        db,
        f"""UPDATE integration_flow SET {field}=1,state_hash=:s,flow_json=:f
        WHERE resume_hash=:r AND {field}=0 AND used_ms IS NULL AND expires_ms>:t""",
        s=sha(state["state"]),
        f=jcs(flow),
        r=row.resume_hash,
        t=now(),
    )
    require(changed.rowcount == 1, "state_invalid")
    db.commit()
    return state


def claim(db, request, state, code, error):
    begin(db)
    row = one(
        db,
        "SELECT * FROM integration_flow WHERE browser_hash=:b AND state_hash=:s AND used_ms IS NULL",
        b=browser_hash(request),
        s=sha(state),
    )
    require(row, "state_invalid")
    require(row.expires_ms > now(), "flow_expired")
    retry = (
        code is None and error in ("login_required", "interaction_required") and not row.interactive_used
    )
    handle = opaque() if retry else None
    changed = sql(
        db,
        """UPDATE integration_flow SET state_hash=NULL,resume_hash=:r,used_ms=:used
              WHERE state_hash=:s AND browser_hash=:b AND expires_ms>:t AND used_ms IS NULL""",
        r=sha(handle) if retry else row.resume_hash,
        used=None if retry or (code and error is None) else now(),
        s=row.state_hash,
        b=row.browser_hash,
        t=now(),
    )
    require(changed.rowcount == 1, "state_invalid")
    db.commit()
    return row, handle


def complete(db, row, claims):
    begin(db)
    flow = parse(row.flow_json)
    require(
        claims.get("iss") == settings.oidc_issuer
        and claims.get("sub")
        and claims.get("nonce") == flow["nonce"],
        "state_invalid",
    )
    p = resolve(
        db,
        evidence("oidc", claims["sub"], claims["iss"]),
        username=claims.get("preferred_username"),
        check_list=bool(flow["ticket_hash"]),
    )
    path = flow["target_path"]
    aid = player_id(path)
    if flow["identity"]:
        require(flow["identity"]["expected_subject"] == claims["sub"], "identity_mismatch")
        if flow["ticket_hash"]:
            ticket = one(
                db, "SELECT * FROM integration_handoff WHERE ticket_hash=:h", h=flow["ticket_hash"]
            )
            require(ticket and ticket.payload_json and ticket.expires_ms > now(), "handoff_expired")
            require(
                frozen(db, ticket).key == p.key and ticket.nav_id == flow["nav_id"], "identity_mismatch"
            )
            target = parse(ticket.payload_json)["target"]
            require(path == PLAYER + str(target["animation_id"]), "state_invalid")
            Catalogue(db).get(aid, target["version"])
            token = ticket_id(ticket)
            require(hmac.compare_digest(sha(token), ticket.ticket_hash), "state_invalid")
            path += (
                "?handoff_id="
                + token
                + "&nav_id="
                + ticket.nav_id
                + "&return_to="
                + quote(ticket.return_path, safe="")
            )
        else:
            nav = flow["nav_id"] or flow["back_id"]
            frame, location, _, out = nav_row(db, nav)
            require(
                frozen(db, frame, False).key == p.key and location == path and out == bool(flow["back_id"]),
                "identity_mismatch",
            )
            Catalogue(db).get(aid)
            base, sep, anchor = path.partition("#")
            path = base + ("?back_id=" if out else "?nav_id=") + nav + sep + anchor
    changed = sql(
        db,
        """UPDATE integration_flow SET used_ms=:t WHERE resume_hash=:r AND browser_hash=:b
              AND state_hash IS NULL AND used_ms IS NULL AND expires_ms>:t""",
        t=now(),
        r=row.resume_hash,
        b=row.browser_hash,
    )
    require(changed.rowcount == 1, "state_invalid")
    jwt = verified_token(p.user, "oidc", claims["sub"])
    db.commit()
    return jwt, path
