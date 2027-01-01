"""Turning Python data into the workspace the viewer opens.

A workspace is the app's own ``.ngv.json``: an edge table, a node table that
always exists, and the styling and layout wrapped around them. Building one
here rather than shipping a bespoke payload means the notebook goes in through
the same door as a dropped file or a shared link, and the same reader on the
other side.

Two things have to be true of everything that goes in. Every cell has to be a
string, a number, a boolean or nothing at all, because that is what a cell is;
NumPy scalars, timestamps and decimals each land as the nearest honest one.
And every column needs a type, taken from a DataFrame's dtype where there is
one and inferred from the values where there is not.
"""

from __future__ import annotations

import base64
import datetime
import decimal
import math
import re
import sys
from collections.abc import Container, Iterable, Iterator, Mapping, Sequence, Set
from typing import Any

FORMAT = "network-graph-viewer"
VERSION = 1

DEFAULT_NODE_ID_COLUMN = "Id"

LAYOUTS = (
    "force",
    "forceatlas2",
    "gpu",
    "hierarchy",
    "radial",
    "circle",
    "grid",
    "circlepack",
    "geo",
    "script",
)

#: What several rows between the same two nodes can come to as one width.
WEIGHT_MERGES = ("sum", "mean", "max")

# Past this an integer would not survive the trip through JSON's number type,
# and an id that rounds is an id that collides with its neighbour.
_MAX_SAFE = 2**53 - 1
_MIN_SAFE = -_MAX_SAFE

_BOOLEAN_WORDS = frozenset({"true", "false", "yes", "no"})

Cell = str | float | int | bool | None
Row = dict[str, Cell]


def _is_missing(value: Any) -> bool:
    """None, NaN, NaT and pandas' NA all mean the cell is empty."""
    if value is None:
        return True
    # Only asked of pandas if pandas is already loaded, which it must be for
    # any of its own missing values to be in hand.
    pandas = sys.modules.get("pandas")
    if pandas is not None:
        try:
            result = pandas.isna(value)
        except (TypeError, ValueError):
            return False
        return result if isinstance(result, bool) else False
    try:
        return bool(value != value)
    except (TypeError, ValueError):
        return False


def to_cell(value: Any) -> Cell:
    """A Python value as a cell.

    Anything the app cannot hold becomes the nearest thing it can, so nothing
    goes missing on the way to the table: an oversized integer keeps its digits
    as text, a timestamp becomes an ISO string, bytes become base64, and
    everything left over is asked for its ``str``.
    """
    if _is_missing(value):
        return None
    if isinstance(value, (str, bytes, bytearray)):
        pass  # Sequences with an .item() of their own; handled below.
    elif hasattr(value, "item"):
        # A NumPy scalar or a 0-d array carries a Python value inside it.
        try:
            value = value.item()
        except (AttributeError, TypeError, ValueError):
            pass
        if _is_missing(value):
            return None

    if isinstance(value, bool):
        return value
    if isinstance(value, int):
        return value if _MIN_SAFE <= value <= _MAX_SAFE else str(value)
    if isinstance(value, float):
        return value if math.isfinite(value) else None
    if isinstance(value, str):
        return value
    if isinstance(value, (bytes, bytearray)):
        # Base64 rather than hex: the app already reads bare base64 as an
        # image, so a column of thumbnails works the moment it lands.
        return base64.b64encode(bytes(value)).decode("ascii")
    if isinstance(value, decimal.Decimal):
        return float(value) if value.is_finite() else None
    if isinstance(value, (datetime.datetime, datetime.date, datetime.time)):
        return value.isoformat()
    if isinstance(value, datetime.timedelta):
        return str(value)
    return str(value)


def _dtype_type(dtype: Any) -> str | None:
    """The column type a dtype settles on its own, or None to go and look."""
    kind = getattr(dtype, "kind", None)
    if kind == "b":
        return "bool"
    if kind in ("i", "u", "f"):
        return "number"
    if kind in ("M", "m"):
        # A timestamp is a quantity to arithmetic and a label to a graph.
        return "text"
    return None


# How the app writes and reads numbers, which is narrower than ``float``: that
# also takes ``nan``, ``1_000`` and the digits of every other script.
_NUMBER = re.compile(r"[-+]?([0-9]+\.?[0-9]*|\.[0-9]+)(e[-+]?[0-9]+)?", re.IGNORECASE)
_DIGITS = re.compile(r"[-+]?[0-9]+")
# Numbers that are not a quantity: 007, a telephone number and 1e5, and 0x1F.
_CODE = re.compile(r"[-+]?0[0-9].*|\+[0-9]{7,}|[-+]?[0-9]+e[0-9]+", re.IGNORECASE)
_RADIX = re.compile(r"0x[0-9a-f]+|0o[0-7]+|0b[01]+", re.IGNORECASE)

_ID_NAME = re.compile(r"(^|[^A-Za-z])(id|key|code|node|name|label)$", re.IGNORECASE)
_ID_SUFFIX = re.compile(r"[a-z](Id|ID|Key|Code|Node|Name|Label)$")


def _as_app_writes(number: float) -> str:
    """A number as JavaScript would write it, which is how the app compares ids."""
    number = number or 0.0  # There is no minus zero in text.
    if number != 0 and not 1e-6 <= abs(number) < 1e21:
        digits, exponent = repr(number).split("e")
        return f"{digits}e{int(exponent):+d}"
    text = format(decimal.Decimal(repr(number)), "f")
    return text.removesuffix(".0")


def infer_column_type(values: Iterable[Cell], *, is_id: bool = False) -> str:
    """Classify a column from its values, the same way the app does on import.

    The rule is the one written out in src/lib/infer.ts, and both sides are held
    to tests/fixtures/column_types.json. A column of ids holds numbers only if
    each one is written as the number would be, since 1.10 and 1.1 are two ids.
    Elsewhere one in five values may be a stray word, but a single code such as
    007 makes the column text. A comma inside a number is never read here: what
    it means depends on the file the text came from, and there is none.
    """
    filled = numbers = exact = booleans = 0
    code = False
    for value in values:
        if value is None:
            continue
        if not isinstance(value, str):
            filled += 1
            if isinstance(value, bool):
                booleans += 1
            else:
                numbers += 1
                exact += 1
            continue
        text = value.strip()
        if text == "":
            continue
        filled += 1
        if _NUMBER.fullmatch(text):
            number = float(text)
            if not math.isfinite(number):
                continue
            numbers += 1
            if _as_app_writes(number) == text:
                exact += 1
            elif _CODE.fullmatch(text) or (_DIGITS.fullmatch(text) and abs(number) > _MAX_SAFE):
                code = True
        elif _RADIX.fullmatch(text):
            code = True
        elif text.lower() in _BOOLEAN_WORDS and not is_id:
            booleans += 1
    if filled == 0:
        return "text"
    if booleans == filled:
        return "bool"
    if is_id:
        return "number" if exact == filled else "text"
    return "number" if not code and numbers / filled >= 0.8 else "text"


def _type_ids(table: dict[str, Any], *ids: str) -> None:
    """Hold the columns of ids to the rule for ids, once it is known which they are."""
    for column in table["columns"]:
        name = column["name"]
        named_like_one = _ID_NAME.search(name.strip()) or _ID_SUFFIX.search(name.strip())
        if column["type"] != "text" and (name in ids or named_like_one):
            column["type"] = infer_column_type((row[name] for row in table["rows"]), is_id=True)


COLUMN_ROLES = ("color", "size", "image", "url", "time")

_COLOR = re.compile(r"^(#[0-9a-fA-F]{3,8}|(rgb|rgba|hsl|hsla)\(.*\))$")
_URL = re.compile(r"^https?://", re.IGNORECASE)
_IMAGE_URL = re.compile(r"\.(png|jpe?g|gif|webp|svg|avif)([?#]|$)", re.IGNORECASE)
_DATA_IMAGE = re.compile(r"^data:image/", re.IGNORECASE)


def infer_column_role(values: Iterable[Cell]) -> str | None:
    """What a text column's values are for, when they say so almost unanimously.

    The viewer runs the same kind of census on import. Deliberately strict,
    and narrower than the app's (named CSS colors need a browser to read):
    a wrong role is worse than none, since the role decides which affordances
    hang on every cell.
    """
    filled = colors = images = urls = 0
    for value in list(values)[:200]:
        if not isinstance(value, str) or value.strip() == "":
            continue
        text = value.strip()
        filled += 1
        if _COLOR.match(text):
            colors += 1
        elif _URL.match(text):
            if _IMAGE_URL.search(text):
                images += 1
            else:
                urls += 1
        elif _DATA_IMAGE.match(text):
            images += 1
    if filled < 2:
        return None
    if colors / filled >= 0.9:
        return "color"
    if images / filled >= 0.9:
        return "image"
    if (urls + images) / filled >= 0.9 and urls > images:
        return "url"
    return None


def _apply_roles(table: dict[str, Any]) -> dict[str, Any]:
    for column in table["columns"]:
        if column["type"] != "text" or "role" in column:
            continue
        role = infer_column_role(row.get(column["name"]) for row in table["rows"])
        if role is not None:
            column["role"] = role
    return table


def _is_dataframe(data: Any) -> bool:
    return hasattr(data, "columns") and hasattr(data, "to_dict") and hasattr(data, "dtypes")


def _is_networkx(data: Any) -> bool:
    return hasattr(data, "edges") and hasattr(data, "nodes") and hasattr(data, "adj")


def _object_column_type(cells: Sequence[Cell]) -> str:
    """The type of a column pandas could only call ``object``.

    Strings all the way down means text, whatever the strings look like: an
    object column holding ``"0071"`` holds a string, because pandas would have
    used an integer dtype if it held a number. Guessing from the digits here
    would drop the leading zeros off an id and collide it with its neighbour.
    Anything more mixed than that goes back to counting, as delimited text does.
    """
    present = [c for c in cells if c is not None and c != ""]
    if present and all(isinstance(c, str) for c in present):
        return "text"
    return infer_column_type(cells)


def _free_name(base: str, taken: Container[str]) -> str:
    """A column name not already taken, numbered the way the app numbers one."""
    if base not in taken:
        return base
    n = 2
    while f"{base} {n}" in taken:
        n += 1
    return f"{base} {n}"


class FrameTable(dict[str, Any]):
    """A table that remembers what the frame it was read from had besides.

    A workspace has no place for a dtype or an index. They stay here, on the
    Python side of the dictionary, so that ``w.edges`` can give them back.
    """

    def __init__(self, table: dict[str, Any], own: Sequence[str], dtypes: dict[str, Any]) -> None:
        super().__init__(table)
        #: The frame's own columns, apart from any its index went into.
        self.own = own
        #: The dtype of every column, those of the index included.
        self.dtypes = dtypes
        #: The columns the index went into, by level.
        self.index: list[str] = []


def _add_column(table: FrameTable, name: str, values: Any, at: int) -> None:
    cells = [to_cell(value) for value in values]
    for row, cell in zip(table["rows"], cells, strict=True):
        row[name] = cell
    kind = _dtype_type(values.dtype) or _object_column_type(cells)
    table["columns"].insert(at, {"name": name, "type": kind})
    table.dtypes[name] = values.dtype


def _add_index(table: FrameTable, index: Any) -> None:
    """Bring a frame's index into its table as columns.

    An index somebody named, or built out of several levels, is data that
    happens to be stored to one side. One with neither is row numbers, or what
    a filter left of them, and stays out.

    ``reset_index`` is this in one call, except that it raises where a level
    shares its name with a column.
    """
    if index.nlevels == 1 and index.name is None:
        return
    own = len(table["columns"])
    for level, label in enumerate(index.names):
        values = index.get_level_values(level)
        name = f"level_{level}" if label is None else str(label)
        taken = {column["name"] for column in table["columns"]}
        if name in taken and [to_cell(v) for v in values] == [r[name] for r in table["rows"]]:
            table.index.append(name)  # Already a column, as ``set_index(drop=False)`` leaves it.
            continue
        name = _free_name(name, taken)
        _add_column(table, name, values, len(table["columns"]))
        table.index.append(name)
    # Where no name says which columns are the ends it is the first two, so the
    # order matters.
    if _index_holds_ends(table, index):
        table["columns"] = [*table["columns"][own:], *table["columns"][:own]]


def _index_holds_ends(table: FrameTable, index: Any) -> bool:
    """Whether a frame's index is likelier to hold the ends of its edges than its columns are.

    Grouping by both ends puts them in the index and leaves the frame holding
    totals. In a frame stacked out of others, or indexed by month, the levels
    describe edges whose ends are still columns. One index on its own does too,
    unless the frame is short of an end without it.
    """
    if len(table.own) < 2:
        return True
    if index.nlevels == 1:
        return False
    # A date is held as text, and is nobody's name.
    names = {
        column["name"]
        for column in table["columns"]
        if column["type"] == "text" and table.dtypes[column["name"]].kind not in "mM"
    }
    if len(names.intersection(table.own)) >= 2:
        return False
    # Numbers could be either. A group comes out once, under the names it was
    # grouped by, where a year and a month repeat.
    return len(names.intersection(table.index)) >= 2 or (
        None not in index.names and index.is_unique
    )


def _table_from_dataframe(frame: Any, name: str) -> FrameTable:
    names = [str(c) for c in frame.columns]
    rows: list[Row] = [
        {str(key): to_cell(value) for key, value in record.items()}
        for record in frame.to_dict(orient="records")
    ]
    if not names:
        rows = [{} for _ in range(len(frame))]  # pandas gives such a frame no records.
    columns = []
    for original, display in zip(frame.columns, names, strict=True):
        cells = [row.get(display) for row in rows]
        kind = _dtype_type(frame.dtypes[original]) or _object_column_type(cells)
        columns.append({"name": display, "type": kind})
    table = FrameTable(
        {"name": name, "columns": columns, "rows": rows},
        own=names,
        dtypes=dict(zip(names, frame.dtypes, strict=True)),
    )
    _add_index(table, frame.index)
    return table


def _table_from_records(records: Iterable[Mapping[str, Any]], name: str) -> dict[str, Any]:
    names: list[str] = []
    rows: list[Row] = []
    for record in records:
        row: Row = {}
        for key, value in record.items():
            key = str(key)
            if key not in names:
                names.append(key)
            row[key] = to_cell(value)
        rows.append(row)
    # Squared off after the fact: a later row may name a column the first did
    # not, and a ragged table is one the app would have to guess about.
    for row in rows:
        for column in names:
            row.setdefault(column, None)
    columns = [
        {"name": column, "type": infer_column_type([row[column] for row in rows])}
        for column in names
    ]
    return {"name": name, "columns": columns, "rows": rows}


def _with_attributes(
    records: Sequence[tuple[dict[str, Any], Mapping[Any, Any]]],
) -> list[dict[str, Any]]:
    """Spread the attributes of a node or an edge out beside what identifies it.

    The columns that hold the graph together win. An attribute with the same
    name as one is kept under a name of its own, the same on every row.
    """
    fixed = dict.fromkeys(name for record, _ in records for name in record)
    attributes = {str(key) for _, attrs in records for key in attrs}
    taken = attributes | fixed.keys()
    renamed = {}
    for name in fixed:
        if name in attributes:
            renamed[name] = _free_name(name, taken)
            taken.add(renamed[name])
    return [
        {**record, **{renamed.get(str(key), str(key)): value for key, value in attrs.items()}}
        for record, attrs in records
    ]


def _keys_were_chosen(edges: Iterable[tuple[Cell, Cell, Cell]]) -> bool:
    """Whether the keys of parallel edges say anything.

    Left to itself networkx counts the edges between two nodes 0, 1, 2, which
    is how it tells them apart and nothing about them.
    """
    by_pair: dict[tuple[Cell, Cell], set[Cell]] = {}
    for u, v, key in edges:
        by_pair.setdefault((u, v), set()).add(key)
    return any(keys != set(range(len(keys))) for keys in by_pair.values())


def _table_from_pairs(
    pairs: Iterable[Sequence[Any]], name: str, source: str, target: str
) -> dict[str, Any]:
    """Edges written as tuples, in any of the forms networkx writes them in.

    Those are ``(u, v)``, ``(u, v, weight)``, ``(u, v, attributes)`` and
    ``(u, v, key, attributes)``.
    """
    ends: list[dict[str, Any]] = []
    attributes: list[Mapping[Any, Any]] = []
    keys: dict[int, Cell] = {}
    for i, pair in enumerate(pairs):
        values = list(pair)
        attrs = values.pop() if values and isinstance(values[-1], Mapping) else None
        if len(values) < 2:
            raise ValueError("An edge needs a source and a target.")
        if attrs is None:
            attrs = {"weight": values[2]} if len(values) > 2 else {}
        elif len(values) > 2:
            keys[i] = to_cell(values[2])
        ends.append({source: to_cell(values[0]), target: to_cell(values[1])})
        attributes.append(attrs)
    if _keys_were_chosen((ends[i][source], ends[i][target], key) for i, key in keys.items()):
        key_name = _free_name("key", (source, target))
        for i, key in keys.items():
            ends[i][key_name] = key
    return _table_from_records(_with_attributes(list(zip(ends, attributes, strict=True))), name)


def _has_no_edges(edges: Any) -> bool:
    if _is_dataframe(edges):
        return len(edges) == 0 and len(edges.columns) == 0
    return len(edges) == 0


def to_table(data: Any, name: str, *, source: str = "source", target: str = "target") -> dict:
    """Any of the shapes an edge list arrives in, as one table."""
    if _is_dataframe(data):
        return _apply_roles(_table_from_dataframe(data, name))
    items = list(data)
    if not items:
        raise ValueError("There are no rows to draw.")
    if isinstance(items[0], Mapping):
        return _apply_roles(_table_from_records(items, name))
    if isinstance(items[0], Sequence) and not isinstance(items[0], (str, bytes)):
        return _apply_roles(_table_from_pairs(items, name, source, target))
    raise TypeError(
        "Edges must be a DataFrame, a sequence of mappings, or a sequence of "
        f"(source, target) pairs; got a sequence of {type(items[0]).__name__}."
    )


def _cell_to_id(value: Cell) -> str | None:
    """A cell as a node id, the way the app reads one: trimmed, and never blank."""
    if value is None:
        return None
    if isinstance(value, bool):
        return "true" if value else "false"
    if isinstance(value, float) and value.is_integer():
        return str(int(value))
    return str(value).strip() or None


def _endpoints(edge_rows: Iterable[Row], source: str, target: str) -> Iterator[str]:
    """Every id the ends of the edges name, in order and as often as they do."""
    for row in edge_rows:
        for end in (_cell_to_id(row.get(source)), _cell_to_id(row.get(target))):
            if end is not None:
                yield end


def derive_nodes(edge_rows: Sequence[Row], source: str, target: str) -> dict[str, Any]:
    """The node table an edge list implies: one row per endpoint, in first-seen order."""
    ends = dict.fromkeys(_endpoints(edge_rows, source, target))
    return {
        "name": "Nodes",
        "columns": [{"name": DEFAULT_NODE_ID_COLUMN, "type": "text"}],
        "rows": [{DEFAULT_NODE_ID_COLUMN: end} for end in ends],
    }


def _reconcile(nodes: dict[str, Any], node_id: str, endpoints: Iterable[str]) -> None:
    """Give every endpoint a node row, so the canvas and the table agree on who exists."""
    known = {
        id_ for id_ in (_cell_to_id(row.get(node_id)) for row in nodes["rows"]) if id_ is not None
    }
    # Every column on every row, so nothing reading the table meets a gap.
    blank = dict.fromkeys(column["name"] for column in nodes["columns"])
    for end in endpoints:
        if end not in known:
            known.add(end)
            nodes["rows"].append({**blank, node_id: end})


# The app's own rule for reading an edge table's header, `guessMapping` in
# src/lib/parse.ts. Both sides are held to tests/fixtures/endpoint_columns.json.
_SOURCE_HINTS = re.compile(
    r"source|src|from|supervisor|manager|parent|origin|start|head", re.IGNORECASE
)
_TARGET_HINTS = re.compile(
    r"target|dst|to|supervisee|report|child|destination|end|employee", re.IGNORECASE
)
_SOURCE_SOFT = re.compile(r"source|src|from|supervisor|manager|parent", re.IGNORECASE)
_TARGET_SOFT = re.compile(r"target|dst|supervisee|report|child|dest", re.IGNORECASE)
# Words for an end that only count in the name of a column, and not beside a date.
_SOURCE_WORDS = re.compile(r"(?:^|[^a-z])(?:payer|sender|caller)(?:[^a-z]|$)", re.IGNORECASE)
_TARGET_WORDS = re.compile(
    r"(?:^|[^a-z])(?:to|payee|receiver|recipient|callee)(?:[^a-z]|$)", re.IGNORECASE
)
_DATED = re.compile(r"(?:^|[^a-z])(?:date|time|year|month|day|valid)(?:[^a-z]|$)", re.IGNORECASE)
# What a column with no name in its file is called, by ``read_csv`` among others.
_NAMELESS = re.compile(r"|Column [A-Z]+|__EMPTY(_[0-9]+)?|Unnamed: [0-9]+")


def _guess_ends(names: Sequence[str], source: str | None, target: str | None) -> tuple[str, str]:
    """The columns holding the ends of each edge, going by what they are called.

    An end the caller named stands, and only the other one is looked for. With
    neither named, both have to be found or the first two columns are taken: one
    match on its own is as likely to be a coincidence. A column its file gave no
    name is passed over there while two others have one, since it is most often
    the row numbers of a frame that was saved with them.
    """
    named = [name for name in names if not _NAMELESS.fullmatch(name)]
    pool = names if len(named) < 2 else named

    def find(
        exact: re.Pattern[str], soft: re.Pattern[str], words: re.Pattern[str], taken: str | None
    ) -> str | None:
        free = [name for name in names if name != taken]
        for matches in (exact.fullmatch, soft.search):
            for name in free:
                if matches(name):
                    return name
        return next((n for n in free if words.search(n) and not _DATED.search(n)), None)

    def other(taken: str) -> str:
        return next((name for name in pool if name != taken), pool[0])

    if source is not None and target is not None:
        return source, target
    if source is not None:
        return source, find(_TARGET_HINTS, _TARGET_SOFT, _TARGET_WORDS, source) or other(source)
    if target is not None:
        return find(_SOURCE_HINTS, _SOURCE_SOFT, _SOURCE_WORDS, target) or other(target), target
    source = find(_SOURCE_HINTS, _SOURCE_SOFT, _SOURCE_WORDS, None)
    target = None if source is None else find(_TARGET_HINTS, _TARGET_SOFT, _TARGET_WORDS, source)
    if source is None or target is None:
        return pool[0], other(pool[0])
    return source, target


_NODE_ID_HINTS = frozenset({"id", "name", "label", "node", "node id", "key"})


def _index_holds_ids(
    index: Any, own: Sequence[str], rows: Sequence[Row], endpoints: Set[str]
) -> bool:
    """Whether the index of a node frame is what holds the ids.

    It usually is: an index is a key, and one made of names was put there by
    hand. The edges are asked anyway, because a column that names more of their
    ends is the better answer. Numbers with no name over them are more often
    where a row was, so they are ids only where the edges name them and no other key.
    """
    if not own:
        return True
    row_numbers = index.name is None and index.dtype.kind in "iuf"
    by_index = len(endpoints & {_cell_to_id(to_cell(value)) for value in index})
    if row_numbers and by_index == 0:
        return False
    held = [{_cell_to_id(row[name]) for row in rows} for name in own]
    if row_numbers:
        # A count can match by accident, but a column that repeats is not a key.
        return not any(endpoints & ids and len(ids) == len(rows) for ids in held)
    by_column = max(len(endpoints & ids) for ids in held)
    if by_index != by_column:
        return by_index > by_column
    # Nothing to choose between them but what they are called.
    named = str(index.name).lower() in _NODE_ID_HINTS
    return index.is_unique and (named or not any(name.lower() in _NODE_ID_HINTS for name in own))


def _read_nodes(nodes: Any, node_id: str | None, endpoints: Set[str]) -> tuple[dict[str, Any], str]:
    """A node table, and the column of it that holds the ids."""
    if not _is_dataframe(nodes):
        table = to_table(nodes, "Nodes")
        return table, node_id or _guess_node_id(table["columns"])
    table = _table_from_dataframe(nodes, "Nodes")
    # A key over several levels says where a row came from before who it is.
    candidates = sorted(table["columns"], key=lambda column: column["name"] not in table.own)
    if node_id is None and nodes.index.nlevels == 1 and len(nodes) > 0:
        if _index_holds_ids(nodes.index, table.own, table["rows"], endpoints):
            if not table.index:
                table.index = [_free_name(DEFAULT_NODE_ID_COLUMN, table.own)]
                _add_column(table, table.index[0], nodes.index, 0)
            node_id = table.index[0]
        else:
            candidates = [c for c in candidates if c["name"] not in table.index]
    return _apply_roles(table), node_id or _guess_node_id(candidates)


def _guess_node_id(columns: Sequence[Mapping[str, str]]) -> str:
    for column in columns:
        if column["name"].lower() in _NODE_ID_HINTS:
            return column["name"]
    for column in columns:
        if column["type"] == "text":
            return column["name"]
    return columns[0]["name"] if columns else DEFAULT_NODE_ID_COLUMN


def _from_networkx(graph: Any) -> tuple[list[tuple[Any, ...]], list[dict[str, Any]]]:
    """A networkx graph as edge tuples and node records, attributes and all."""
    keys = {"keys": True} if graph.is_multigraph() else {}
    edges = [
        (_cell_to_id(to_cell(u)), _cell_to_id(to_cell(v)), *rest)
        for u, v, *rest in graph.edges(data=True, **keys)
    ]
    nodes = _with_attributes(
        [
            ({DEFAULT_NODE_ID_COLUMN: _cell_to_id(to_cell(n))}, data)
            for n, data in graph.nodes(data=True)
        ]
    )
    return edges, nodes


# How far apart the app's own layouts leave two neighbours, near enough. Points
# from a layout drawn to a unit square would otherwise all share one node's space.
_NODE_ROOM = 80


def _read_positions(positions: Mapping[Any, Any]) -> dict[str, dict[str, float]]:
    """Where each node sits, by id, in the app's coordinates.

    An ``{"x": ..., "y": ...}`` mapping is what the app itself writes and goes
    back as it is. A pair is what networkx and matplotlib use, where y counts
    upwards and the size of the drawing is nobody's concern, so pairs are turned
    the app's way up and spread out until the nodes have room.
    """
    placed: dict[str, dict[str, float]] = {}
    pairs: list[str] = []
    for node, point in positions.items():
        id_ = _cell_to_id(to_cell(node))
        if id_ is None:
            continue
        try:
            if isinstance(point, Mapping):
                x, y = float(point["x"]), float(point["y"])
            else:
                x, y = (float(value) for value in point)
                y = -y
                pairs.append(id_)
        except (KeyError, TypeError, ValueError):
            x = y = math.nan
        if not (math.isfinite(x) and math.isfinite(y)):
            raise ValueError(
                f"The position of {node!r} must be an (x, y) pair or a mapping with "
                f"'x' and 'y', both finite numbers; got {point!r}."
            )
        placed[id_] = {"x": x, "y": y}

    points = [placed[id_] for id_ in pairs]
    if points:
        size = max(max(p[a] for p in points) - min(p[a] for p in points) for a in ("x", "y"))
        scale = max(1.0, _NODE_ROOM * math.sqrt(len(points)) / size) if size > 0 else 1.0
        for point in points:
            point["x"] *= scale
            point["y"] *= scale
    return placed


def _style_token(value: str | None, *, default: str) -> str:
    """A column name as a style token, or a token that already is one."""
    if value is None:
        return default
    return value if ":" in value else f"column:{value}"


_HEX_COLOR = re.compile(r"#[0-9a-fA-F]{6}$")


def _valid_type_block(
    value: Mapping[str, Any], *, number_key: str, string_keys: Sequence[str]
) -> dict[str, Any]:
    """A per-type override block, shape-checked the way the app checks it.

    Colors are held to '#rrggbb' because that is all that survives the app's
    own parsing; better a loud error here than a silently grey mark there.
    The node block's number is 'size' (a radius) and the edge block's is
    'width' (a stroke); both may pick their own hover details with 'attrs'.
    """
    column = value.get("column")
    styles = value.get("styles")
    if not isinstance(column, str) or not isinstance(styles, Mapping):
        raise ValueError("A type styles block needs a 'column' name and a 'styles' mapping.")
    out: dict[str, dict[str, Any]] = {}
    for key, raw in styles.items():
        if not isinstance(raw, Mapping):
            raise ValueError(f"type styles for {key!r} must be a mapping.")
        entry: dict[str, Any] = {}
        if "color" in raw:
            color = raw["color"]
            if not isinstance(color, str) or not _HEX_COLOR.fullmatch(color):
                raise ValueError(f"type style color for {key!r} must be '#rrggbb'.")
            entry["color"] = color
        if number_key in raw:
            number = raw[number_key]
            if isinstance(number, bool) or not isinstance(number, (int, float)):
                raise ValueError(f"type style {number_key} for {key!r} must be a number.")
            entry[number_key] = number
        for name in string_keys:
            if name in raw:
                text = raw[name]
                if not isinstance(text, str):
                    raise ValueError(f"type style {name} for {key!r} must be a string.")
                entry[name] = text
        if "attrs" in raw:
            attrs = raw["attrs"]
            if (
                not isinstance(attrs, Sequence)
                or isinstance(attrs, (str, bytes))
                or not all(isinstance(a, str) for a in attrs)
            ):
                raise ValueError(f"type style attrs for {key!r} must be a list of column names.")
            entry["attrs"] = list(attrs)
        if entry:
            out[str(key)] = entry
    return {"column": column, "styles": out}


def build_workspace(
    edges: Any,
    *,
    source: str | None = None,
    target: str | None = None,
    nodes: Any = None,
    node_id: str | None = None,
    node_attrs: Sequence[str] | None = None,
    roles: Mapping[str, str] | None = None,
    type_styles: Mapping[str, Any] | None = None,
    edge_type_styles: Mapping[str, Any] | None = None,
    name: str = "Graph",
    color: str | None = None,
    size: str | None = None,
    image: str | None = None,
    label: str | None = None,
    edge_color: str | None = None,
    edge_width: str | None = None,
    edge_width_merge: str | None = None,
    directed: bool | None = None,
    arrows: bool = True,
    spacing: float = 1.0,
    layout: str = "force",
    show_isolated: bool | None = None,
    positions: Mapping[Any, Mapping[str, float] | Sequence[float]] | None = None,
    pinned: Sequence[Any] | None = None,
) -> dict[str, Any]:
    """Assemble a workspace the viewer can open.

    ``edges`` may be a DataFrame, a sequence of mappings, a sequence of
    ``(source, target)`` pairs, or a networkx graph, in which case the node
    attributes come along with it. A pair can go on to a weight, a mapping of
    attributes, or a key and a mapping, as ``graph.edges`` writes them. There
    may be no edges at all, as long as there are nodes.

    ``source`` and ``target`` name the columns holding the ends of each edge.
    Left out, they are found by name the way the app finds them, or are the
    first two columns where nothing is named like an end. A frame's named index
    and the levels of a ``MultiIndex`` count as columns. ``node_id`` does the
    same for the ``nodes`` table, which may also be a frame indexed by its ids.

    A networkx attribute that shares a name with one of the columns the graph
    itself needs (``source``, ``target``, ``key`` or ``Id``) is numbered, as in
    ``source 2``. The keys of a multigraph become the ``key`` column unless they
    are the ones networkx counts out by itself.

    ``positions`` places nodes by id. An ``(x, y)`` pair is read the way
    networkx and matplotlib draw it, with y upwards, and a layout too small for
    its nodes, such as ``nx.spring_layout`` gives, is enlarged as a whole. An
    ``{"x": x, "y": y}`` mapping is the app's own form, with y downwards, and is
    used exactly as it is.

    ``directed`` says whether the edges point from their source to their target,
    which is what the measures go by. By default a networkx graph says so itself
    and everything else is directed. ``arrows=False`` leaves the arrowheads off a
    directed graph, and an undirected one has none either way.

    ``edge_width_merge`` says what the rows between the same two nodes come to in
    the ``edge_width`` column: ``"sum"``, ``"max"`` or ``"mean"``, which is what
    it is when left out.

    The style's optional curve fields (``nodeSizeCurve``, ``nodeColorCurve``,
    ``edgeWidthCurve``) are not emitted here; they can be chosen in the app,
    and a workspace without them keeps each channel's default scale.
    """
    if layout not in LAYOUTS:
        raise ValueError(f"Unknown layout {layout!r}; expected one of {', '.join(LAYOUTS)}.")
    if edge_width_merge is not None and edge_width_merge not in WEIGHT_MERGES:
        raise ValueError(
            f"Unknown edge_width_merge {edge_width_merge!r}; "
            f"expected one of {', '.join(WEIGHT_MERGES)}."
        )

    # What the ends are called in data that has no names for them.
    ends = (source or _free_name("source", (target,)), target or _free_name("target", (source,)))
    if _is_networkx(edges):
        if nodes is not None:
            raise TypeError("A networkx graph already carries its nodes; pass one or the other.")
        if directed is None:
            directed = edges.is_directed()
        edges, nodes = _from_networkx(edges)
        source, target = ends

    if not _is_dataframe(edges):
        edges = list(edges)
    if nodes is not None and _has_no_edges(edges):
        columns = [{"name": end, "type": "text"} for end in ends]
        edge_table: dict[str, Any] = {"name": "Edges", "columns": columns, "rows": []}
    else:
        edge_table = to_table(edges, "Edges", source=ends[0], target=ends[1])
    edge_columns = [c["name"] for c in edge_table["columns"]]
    if len(edge_columns) < 2:
        raise ValueError("An edge list needs at least two columns: a source and a target.")

    source, target = _guess_ends(edge_columns, source, target)
    for role, column in (("source", source), ("target", target)):
        if column not in edge_columns:
            raise ValueError(
                f"No {role} column named {column!r}; the edge table has "
                f"{', '.join(repr(c) for c in edge_columns)}."
            )

    declared = nodes is not None
    if declared:
        endpoints = dict.fromkeys(_endpoints(edge_table["rows"], source, target))
        node_table, node_id = _read_nodes(nodes, node_id, endpoints.keys())
        if node_id not in [c["name"] for c in node_table["columns"]]:
            raise ValueError(f"No node id column named {node_id!r} in the node table.")
        _reconcile(node_table, node_id, endpoints)
    else:
        node_table = derive_nodes(edge_table["rows"], source, target)
        node_id = DEFAULT_NODE_ID_COLUMN
    _type_ids(edge_table, source, target)
    _type_ids(node_table, node_id)

    if node_attrs is not None:
        node_columns = [c["name"] for c in node_table["columns"]]
        for column in node_attrs:
            if column not in node_columns:
                raise ValueError(
                    f"No node column named {column!r} for node_attrs; the node table has "
                    f"{', '.join(repr(c) for c in node_columns)}."
                )

    # Declared roles override the census, wherever the name matches.
    for column_name, role in (roles or {}).items():
        if role not in COLUMN_ROLES:
            raise ValueError(f"Unknown role {role!r}; expected one of {', '.join(COLUMN_ROLES)}.")
        matched = False
        for table in (edge_table, node_table):
            for column in table["columns"]:
                if column["name"] == column_name:
                    column["role"] = role
                    matched = True
        if not matched:
            raise ValueError(f"No column named {column_name!r} to give the {role!r} role.")

    return {
        "format": FORMAT,
        "version": VERSION,
        "doc": {
            "name": name,
            "edges": edge_table,
            "nodes": node_table,
            "nodeIdColumn": node_id,
            "mapping": {
                "source": source,
                "target": target,
                "attrs": [c for c in edge_columns if c not in (source, target)],
                # Absent means every node column; only a chosen set is written.
                **({} if node_attrs is None else {"nodeAttrs": list(node_attrs)}),
            },
            "nodesDeclared": declared,
            # Directed is what a document is that says nothing.
            **({} if directed is None or directed else {"undirected": True}),
        },
        "style": {
            "nodeColor": _style_token(color, default="none"),
            "nodeSize": _style_token(size, default="metric:degree"),
            "nodeImage": _style_token(image, default="none"),
            "nodeLabel": _style_token(label, default="none"),
            "edgeColor": _style_token(edge_color, default="uniform"),
            "edgeWidth": _style_token(edge_width, default="uniform"),
            **({} if edge_width_merge is None else {"edgeWidthMerge": edge_width_merge}),
            "arrows": arrows,
            "spacing": spacing,
            **(
                {}
                if type_styles is None
                else {
                    "typeStyles": _valid_type_block(
                        type_styles, number_key="size", string_keys=("image", "labelColumn")
                    )
                }
            ),
            **(
                {}
                if edge_type_styles is None
                else {
                    "edgeTypeStyles": _valid_type_block(
                        edge_type_styles, number_key="width", string_keys=()
                    )
                }
            ),
        },
        "chain": [],
        "layout": layout,
        "layoutParams": {},
        "showIsolated": declared if show_isolated is None else show_isolated,
        "preventOverlap": False,
        "positions": _read_positions({} if positions is None else positions),
        # That nothing has been edited, which the app wouldn't take its absence for.
        "edits": None,
        # Written the way the app writes it: only when something is pinned.
        **({} if not pinned else {"pinned": [_cell_to_id(to_cell(p)) for p in pinned]}),
    }
