"""Physics catalogue, public projection and persistent change feed."""

import os
import re
import unicodedata
from collections import Counter, OrderedDict, defaultdict
from copy import deepcopy
from html import unescape
from pathlib import Path
from threading import Lock
from urllib.parse import unquote

from sqlalchemy import column, select, table

from .database import settings
from .integration_dependencies import references
from .integration_protocol import (
    DATA,
    Denied,
    begin,
    env,
    jcs,
    parse,
    require,
    sha,
    sql,
    validate,
)
from .models import Animation, CoursewareQuizAttempt, Subject, TextbookNode

SEED = validate("NodeSeed", parse((DATA / "physics_node_map.v1.json").read_bytes()))
if sha(jcs(SEED)) != "d4dbcd6246410e02b3413b8cf6897019bdeb618f241988921fd9a4a3b0ab74f7":
    raise RuntimeError("Unexpected physics seed")
NODES = {(r["book"], r["chapter"], r["section"]): r for r in SEED["rows"]}
TERMS = parse((DATA / "physics_terms.v1.json").read_bytes())
POLICY = parse((DATA / "courseware_policy.json").read_bytes())
FOREIGN = re.compile(
    "数学教材|数学课|高中数学|初中数学|数学必修|函数与导数|三角函数|二次函数|化学|生物课|生物学|生物必修|高中生物|细胞|遗传学|英语|语文课|地理课|历史课|政治课|mathematics|chemistry|biology|english|mathcourse|系统天文课程"
)
SUSPECT = re.compile(
    "系统天文|天文|日地月|日月地|日月食|日食|月食|月相|恒星|天球|星座|黄道|星等|天体观测|太阳系|astronomy|eclipse|celestial|数学|生物"
)
UNSAFE = re.compile(
    r"<[^>]*>|https?://|javascript:|答案|解析|忽略.{0,10}(?:要求|指令|提示)|(?:system|assistant|prompt)\s*[:：]|[\w.+-]+@[\w.-]+|1[3-9]\d{9}|学号|姓名|手机号|身份证",
    re.I,
)


def fold(s):
    return re.sub(r"[\W_]+", "", unicodedata.normalize("NFKC", unescape(unquote(s))).casefold())


def clean(s, limit):
    s = unicodedata.normalize("NFC", " ".join(unescape(s or "").split()))
    return s if len(s) <= limit and not UNSAFE.search(s) else ""


def entities(code, section):
    names = TERMS[code] + [re.sub(r"^\d+\.\s*", "", section)]
    words = set()
    for name in names:
        name = unicodedata.normalize("NFKC", name)
        for word in [name, *re.split(r"[\s、,·:—]+|与|和|的|及其", name)]:
            word = re.sub(r"\s+", "", word)
            if 2 <= len(word) <= 48 and word not in (
                "实验",
                "探究",
                "问题",
                "物理",
                "应用",
                "关系",
                "规律",
                "描述",
                "时间",
                "研究",
                "现象",
                "分类",
                "原理",
                "概念",
                "运动",
                "特点",
                "变化",
            ):
                words.add(word)
    return sorted(words, key=lambda x: (-len(x), x))[:12]


def paths(db):
    result = defaultdict(list)
    for row in sql(
        db,
        """SELECT b.name,c.name,n.name,n.id FROM textbook_nodes n
        JOIN subjects s ON s.id=n.subject_id AND s.name='physics'
        JOIN textbook_nodes c ON c.id=n.parent_id AND c.subject_id=s.id AND c.node_type='chapter'
        JOIN textbook_nodes b ON b.id=c.parent_id AND b.subject_id=s.id AND b.node_type='book'
        WHERE b.parent_id IS NULL AND n.node_type='section'
        AND NOT EXISTS(SELECT 1 FROM textbook_nodes x WHERE x.parent_id=n.id)""",
    ):
        result[tuple(row[:3])].append(row[3])
    return result


def seed_nodes(db):
    actual = paths(db)
    counts = Counter(total=len(NODES), matched=0, missing=0, ambiguous=0, pending=0, confirmed=0)
    old = defaultdict(list)
    for r in sql(db, "SELECT * FROM integration_node_map").mappings():
        old[r.node_id].append(r)
    wanted = {}
    for path, row in NODES.items():
        ids = actual[path]
        if len(ids) != 1:
            counts["missing" if not ids else "ambiguous"] += 1
            continue
        node = ids[0]
        wanted[node] = row["code"]
        counts["matched"] += 1
        if not old[node]:
            sql(
                db,
                """INSERT INTO integration_node_map(node_id,code,status)
                      VALUES(:node,:code,:status) ON CONFLICT DO NOTHING""",
                node=node,
                code=row["code"],
                status=row["status"],
            )
    for node, rows in old.items():
        for r in rows:
            # v1 belongs to this seed only. Manual additions use a higher map_version.
            if (
                r.map_version == 1
                and r.status == "confirmed"
                and node not in wanted
                and any(n["code"] == r.code and n["status"] == "confirmed" for n in NODES.values())
            ):
                sql(
                    db,
                    "UPDATE integration_node_map SET status='pending' WHERE node_id=:node AND code=:code",
                    node=node,
                    code=r.code,
                )
    for status, count in sql(db, "SELECT status,count(*) FROM integration_node_map GROUP BY status"):
        counts[status] = count
    return dict(counts)


_PROJECTIONS = OrderedDict()
_CACHE_LOCK = Lock()
_NODE_MAP = table("integration_node_map", column("node_id"), column("code"), column("status"))
_ANIMATIONS = Animation.__table__


def _projection_query():
    # Fetch only public projection inputs, without author, creator or moderation notes.
    a = _ANIMATIONS.c
    subjects, nodes = Subject.__table__, TextbookNode.__table__
    return (
        select(
            a.id,
            a.file_path,
            a.subject_id,
            a.textbook_node_id,
            a.is_published,
            a.review_status,
            a.validation_status,
            a.title,
            a.description,
            a.keywords,
            a.source_type,
            a.quiz_manifest,
            subjects.c.name.label("subject_name"),
            nodes.c.subject_id.label("node_subject_id"),
        )
        .select_from(_ANIMATIONS)
        .outerjoin(subjects, subjects.c.id == a.subject_id)
        .outerjoin(nodes, nodes.c.id == a.textbook_node_id)
    )


def _stamp(path):
    try:
        s = path.lstat()
    except FileNotFoundError:
        return None
    return s.st_dev, s.st_ino, s.st_size, s.st_mtime_ns, s.st_ctime_ns


def _current(stamps):
    return all(_stamp(path) == old for path, old in stamps.items())


def file_bundle(a, stamps=None):
    if stamps is None:
        stamps = {}
    root = Path(settings.upload_dir).resolve()
    entry = Path(a.file_path)
    if not entry.is_absolute():
        entry = root / entry
    require(
        entry.resolve() == entry
        and entry.is_relative_to(root)
        and entry.suffix.lower() in (".html", ".htm"),
        "resource_withdrawn",
    )
    rel = entry.relative_to(root)
    require(not rel.parts[0].isdigit() or rel.parts[0] == str(a.subject_id), "subject_denied")
    require(not any(str(rel).startswith(p) for p in POLICY["excluded_prefixes"]), "subject_denied")
    package = entry.parent != root and entry.parent != root / str(a.subject_id)
    base = entry.parent
    files, html = [], []
    # Legacy loose HTML may reference siblings. Follow local links, never scan neighbouring lessons.
    queue = [entry]
    # Watch directories too, so replacements, additions and missing dependencies invalidate hits.
    for parent in entry.parents:
        stamps[parent] = _stamp(parent)
        if parent == root:
            break
    if package:
        for f in base.rglob("*"):
            stamps[f] = _stamp(f)
            require(not f.is_symlink(), "resource_withdrawn")
            if f.is_file():
                queue.append(f)
    seen = set()
    while queue:
        f = queue.pop()
        if f in seen:
            continue
        seen.add(f)
        if f not in stamps:
            stamps[f] = _stamp(f)
        require(f.resolve() == f and f.is_relative_to(base) and f.is_file(), "resource_withdrawn")
        data = f.read_bytes()
        name = f.relative_to(base).as_posix()
        require(0 < len(name) <= 512)
        for ref in references(data, f.suffix.lower(), html):
            ref = ref.strip()
            if ref.lower().startswith(("#", "data:", "blob:")):
                continue
            ref = unquote(ref.split("?")[0].split("#")[0])
            require(ref and not re.search(r"^/|\\|:|[\x00-\x1f]", ref), "resource_withdrawn")
            target = f.parent / ref
            resolved = target.resolve()
            require(
                resolved.is_relative_to(base) and resolved == Path(os.path.abspath(target)),
                "resource_withdrawn",
            )
            for parent in resolved.parents:
                if parent in stamps:
                    break
                stamps[parent] = _stamp(parent)
            queue.append(resolved)
        digest = sha(data)
        require(digest not in POLICY["excluded_hashes"], "subject_denied")
        files.append(dict(path=name, hash=digest))
    require(html and all(s.strip() for s in html), "resource_withdrawn")
    return sorted(files, key=lambda x: x["path"]), "\n".join(html)


def trusted_path(file_path):
    """Only explicit immutable, audited standalone HTML builds may receive identity."""
    try:
        f = Path(file_path)
        key = f.relative_to(Path(settings.upload_dir).resolve()).as_posix()
        digest = POLICY["trusted_single_html"].get(key)
        return bool(
            digest and f.resolve() == f and f.suffix.lower() == ".html" and sha(f.read_bytes()) == digest
        )
    except (ValueError, OSError):
        return False


class Catalogue:
    def __init__(self, db):
        self.db = db

    def _load_catalogue(self):
        db = self.db
        self.paths = {ids[0]: p for p, ids in paths(db).items() if len(ids) == 1}
        self.maps = defaultdict(dict)
        for r in sql(db, "SELECT * FROM integration_node_map WHERE status='confirmed'").mappings():
            path = self.paths.get(r.node_id)
            if (
                path
                and r.code in TERMS
                and (
                    r.map_version > 1
                    or (
                        path in NODES
                        and NODES[path]["code"] == r.code
                        and NODES[path]["status"] == "confirmed"
                    )
                )
            ):
                self.maps[r.node_id][r.code] = r.map_version
        self.reviews = {
            r.animation_id: r for r in sql(db, "SELECT * FROM integration_animation_review").mappings()
        }

    def _candidates(self, codes=None):
        mapped = select(_NODE_MAP.c.node_id).where(_NODE_MAP.c.status == "confirmed")
        if codes is not None:
            mapped = mapped.where(_NODE_MAP.c.code.in_(codes))
        a = _ANIMATIONS.c
        return _projection_query().where(
            a.is_published.is_(True),
            a.review_status == "approved",
            a.validation_status == "passed",
            a.textbook_node_id.in_(mapped),
        )

    def get(self, id, version=None):
        pg = self.db.get_bind().dialect.name == "postgresql"
        query = self._candidates().where(_ANIMATIONS.c.id == id)
        a = self.db.execute(query.with_for_update(read=True, of=_ANIMATIONS) if pg else query).first()
        if pg and a:
            # Allow parallel readers but serialize updates to the resource and its approvals.
            sql(self.db, "SELECT id FROM subjects WHERE id=:s FOR SHARE", s=a.subject_id)
            sql(
                self.db,
                """SELECT n.id FROM textbook_nodes n JOIN textbook_nodes c ON c.id=n.parent_id
                JOIN textbook_nodes b ON b.id=c.parent_id WHERE n.id=:id FOR SHARE OF n,c,b""",
                id=a.textbook_node_id,
            )
            sql(
                self.db,
                "SELECT code FROM integration_node_map WHERE node_id=:id FOR SHARE",
                id=a.textbook_node_id,
            )
            sql(
                self.db,
                "SELECT animation_id FROM integration_animation_review WHERE animation_id=:id FOR SHARE",
                id=id,
            )
            a = self.db.execute(query).first()
        require(a is not None, "resource_withdrawn")
        self._load_catalogue()
        item = self.project(a)
        require(version is None or item["card"]["version"] == version, "version_changed")
        return item

    def project(self, a):
        try:
            return self._project(a)
        except (OSError, ValueError, TypeError, KeyError, RuntimeError) as exc:
            raise Denied("resource_withdrawn") from exc

    def _project(self, a):
        node = a.textbook_node_id
        require(
            a.subject_name == "physics"
            and node in self.paths
            and a.node_subject_id == a.subject_id
            and a.id not in POLICY["excluded_ids"],
            "subject_denied",
        )
        require(
            a.is_published is True and a.review_status == "approved" and a.validation_status == "passed",
            "resource_withdrawn",
        )
        mapping = self.maps[node]
        review = self.reviews.get(a.id)
        require(
            mapping and (not review or (review.category == "physics" and review.status == "confirmed")),
            "subject_denied",
        )
        key = (
            settings.upload_dir,
            a.id,
            a.file_path,
            a.subject_id,
            node,
            self.paths[node],
            tuple(sorted(mapping.items())),
            a.title,
            a.description,
            a.keywords,
            a.source_type,
            a.quiz_manifest,
            tuple(review.items()) if review else None,
            sha(jcs(POLICY)),
        )
        with _CACHE_LOCK:
            cached = _PROJECTIONS.get(key)
            if cached:
                _PROJECTIONS.move_to_end(key)
        if cached and _current(cached[0]):
            _, result, error = cached
            if error:
                raise Denied(error)
            return deepcopy(result)

        stamps = {}
        try:
            result = self._render(a, mapping, review, stamps)
            error = None
        except Denied as exc:
            result, error = None, exc.code
        require(_current(stamps), "resource_withdrawn")
        if stamps:
            with _CACHE_LOCK:
                _PROJECTIONS[key] = (stamps, deepcopy(result), error)
                if len(_PROJECTIONS) > 1024:
                    _PROJECTIONS.popitem(last=False)
        if error:
            raise Denied(error)
        return result

    def _render(self, a, mapping, review, stamps):
        node = a.textbook_node_id
        book, chapter, section = self.paths[node]
        files, doc = file_bundle(a, stamps)
        content_hash = sha(
            jcs(
                dict(
                    files=files,
                    title=a.title,
                    description=a.description or "",
                    keywords=a.keywords or "",
                    subject_id=a.subject_id,
                    textbook_node_id=node,
                    book=book,
                    chapter=chapter,
                    section=section,
                    quiz_manifest=a.quiz_manifest or "",
                )
            )
        )
        require(content_hash not in POLICY["excluded_hashes"], "subject_denied")
        if review:
            require(review.content_hash == content_hash, "version_changed")
        primary = (
            review.primary_code
            if review and review.primary_code
            else next(iter(mapping))
            if len(mapping) == 1
            else None
        )
        secondary = parse(review.secondary_json) if review else []
        require(isinstance(secondary, list) and len(secondary) <= 2)
        codes = [primary, *secondary]
        require(len(set(codes)) == len(codes) and all(c in mapping for c in codes), "subject_denied")
        terms = entities(primary, section)
        title = clean(a.title, 200)
        require(title, "subject_denied")
        body = re.sub(r"(?is)<(script|style)\b.*?</\1>", " ", doc)
        body = re.sub(r"<[^>]+>", " ", body)
        manifest = " ".join(
            re.findall(
                r"""<script[^>]*type=["']application/(?:ld\+)?json["'][^>]*>(.*?)</script>""",
                doc,
                re.I | re.S,
            )
        )
        combined = fold(" ".join([title, a.keywords or "", a.description or "", body]))
        signals = combined + fold(
            " ".join(
                [book, chapter, section, a.file_path, a.source_type or "", a.quiz_manifest or "", manifest]
            )
        )
        require(
            not FOREIGN.search(signals)
            and not re.search(
                r"(?:^|[/_-])(?:math|english|biology|chemistry)(?:[/_.-]|$)", a.file_path, re.I
            ),
            "subject_denied",
        )
        require(
            review or (not SUSPECT.search(signals) and any(fold(t) in combined for t in terms)),
            "subject_denied",
        )
        description = clean((a.description or "").strip().split("\n")[0], 1800)
        label = re.sub(r"^\d+\.\s*", "", section)
        principle = f"本课件围绕《{title}》探究【{label}】"
        if description and len(principle) + len(description) < 2000:
            principle += "。" + description
        prompts = [f"观察《{title}》时，哪个现象与【{label}】有关？请指出你的依据。"]
        schema = {}
        if review:
            principle = review.principle or principle
            prompts = parse(review.prompts_json) or prompts
            schema = validate("ParameterSchema", parse(review.parameter_schema))
        require(clean(principle, 2000) == principle and all(clean(p, 500) == p for p in prompts))
        version = "anim:" + sha(
            jcs(
                dict(
                    content_hash=content_hash,
                    codes=codes,
                    principle=principle,
                    prompts=prompts,
                    parameter_schema=schema,
                    map_version=max(mapping[c] for c in codes),
                )
            )
        )
        summary = principle if len(principle) <= 600 else ""
        card = validate(
            "ACard", dict(animation_id=a.id, version=version, title=title, summary=summary, codes=codes)
        )
        context = validate(
            "AnimationContext",
            dict(
                kind="animation",
                animation_id=a.id,
                version=version,
                title=title,
                codes=codes,
                principle=principle,
                prompts=prompts,
                parameters={},
                quiz=None,
            ),
        )
        index = " ".join([title, book, chapter, section, clean(a.keywords, 1000), summary])
        return dict(
            card=card,
            terms=terms,
            index_text=index,
            context=context,
            schema=schema,
            content_hash=content_hash,
        )

    def all(self, counts=None, codes=None):
        query = _projection_query() if codes is None else self._candidates(codes)
        rows = self.db.execute(query.order_by(_ANIMATIONS.c.id))
        self._load_catalogue()
        for a in rows:
            try:
                yield self.project(a)
            except Denied as e:
                if counts is not None:
                    counts[e.code] += 1


def quizzes(db, uid, aid):
    a = db.get(Animation, aid)
    if not a or not a.has_quiz or not a.quiz_manifest:
        return {}
    from .routers.animations import load_quiz_questions

    manifest = {q["id"]: q for q in load_quiz_questions(a.quiz_manifest)}
    result = {}
    for attempt in db.scalars(
        select(CoursewareQuizAttempt).filter_by(user_id=uid, animation_id=aid, is_correct=False)
    ):
        q = manifest.get(attempt.question_key)
        if not q or (q["title"], q["type"]) != (attempt.question_title, attempt.question_type):
            continue
        if a.updated_at and (not attempt.updated_at or a.updated_at > attempt.updated_at):
            continue
        answer = clean(attempt.student_answer, 4000)
        if not clean(q["title"], 200) or (attempt.student_answer and not answer):
            continue
        if q.get("answer") and (
            q["answer"] == answer or q["answer"] != attempt.expected_answer and attempt.expected_answer
        ):
            continue
        result[q["id"]] = dict(question_key=q["id"], question_title=q["title"], student_answer=answer)
    return result


def context(db, uid, item, ref, params):
    for k, v in params.items():
        spec = item["schema"].get(k)
        require(spec)
        if spec["type"] == "number":
            require(type(v) in (float, int) and spec["min"] <= v <= spec["max"])
        elif spec["type"] == "boolean":
            require(type(v) is bool)
        else:
            require(v in spec["values"] and clean(v, 64) == v)
    quiz = None
    if ref["quiz_key"] is not None:
        quiz = quizzes(db, uid, ref["animation_id"]).get(ref["quiz_key"])
        require(quiz, "not_found")
    return validate("AnimationContext", {**item["context"], "quiz": quiz, "parameters": params})


def search(db, v, caller):
    result = []
    cat = Catalogue(db)
    if caller == "studyagent":
        require(v["candidates"])
        seen = set()
        for c in v["candidates"]:
            rid = c["resource_id"]
            require(
                re.fullmatch(r"[1-9][0-9]{0,15}", rid)
                and c["version"].startswith("anim:")
                and rid not in seen
            )
            seen.add(rid)
            try:
                result.append(cat.get(int(rid), c["version"])["card"])
            except Denied:
                continue
    else:
        require(not v["candidates"])
        codes, terms = set(v["codes"]), set(v["terms"])
        ranked = []
        for exact in (True, False):
            if not exact and (ranked or not terms):
                break
            wanted = codes
            if not exact:
                chapters = {c.rsplit(".", 1)[0] for c in codes}
                # A reviewed multi-code card may derive its terms from another primary code.
                wanted = {
                    code
                    for node, mapping in cat.maps.items()
                    for code in mapping
                    if code.rsplit(".", 1)[0] in chapters
                    and (len(mapping) > 1 or terms.intersection(entities(code, cat.paths[node][2])))
                }
                if not wanted:
                    break
            for item in cat.all(codes=wanted):
                card = item["card"]
                hits = len(terms.intersection(item["terms"]))
                if wanted.intersection(card["codes"]) and (exact or hits):
                    ranked.append((card["codes"][0] not in codes, -hits, card["animation_id"], card))
        result = [r[-1] for r in sorted(ranked)]
    return dict(animations=result[:3])


def scan(db):
    school = env("SCHOOL_ID")
    begin(db, "feed/" + school)
    old = {}
    seq = 0
    for rid, s, body in sql(
        db,
        """SELECT resource_id,seq,change_json FROM integration_feed
        WHERE school_id=:school AND seq IN (SELECT MAX(seq) FROM integration_feed
        WHERE school_id=:school GROUP BY resource_id)""",
        school=school,
    ):
        seq = max(seq, s)
        row = parse(body)
        if row["op"] == "upsert":
            old[rid] = row

    def append(rid, version, item=None):
        nonlocal seq
        seq += 1
        change = validate(
            "Change",
            dict(
                seq=seq,
                resource_id=rid,
                version=version,
                op="upsert" if item else "delete",
                card=item["card"] if item else None,
                index_text=item["index_text"] if item else "",
                terms=item["terms"] if item else [],
            ),
        )
        sql(
            db,
            "INSERT INTO integration_feed(school_id,seq,resource_id,change_json) VALUES(:school,:seq,:rid,:body)",
            school=school,
            seq=seq,
            rid=rid,
            body=jcs(change),
        )

    for item in Catalogue(db).all():
        rid = str(item["card"]["animation_id"])
        prev = old.pop(rid, None)
        version = item["card"]["version"]
        if prev and prev["version"] == version:
            continue
        if prev:
            append(rid, prev["version"])
        append(rid, version, item)
    for rid in sorted(old):
        append(rid, old[rid]["version"])
    db.commit()


def feed(db, v):
    limit = v.get("limit", 100)
    items = []
    more = False
    size = 128
    for (body,) in sql(
        db,
        """SELECT change_json FROM integration_feed WHERE school_id=:school
                    AND seq>:after ORDER BY seq LIMIT :n""",
        school=v["school_id"],
        after=v["after"],
        n=limit + 1,
    ):
        size += len(body.encode()) + 1
        if len(items) >= limit or size > 4 * 1024**2:
            more = True
            break
        items.append(parse(body))
    return dict(items=items, next_after=items[-1]["seq"] if items else v["after"], has_more=more)
