import { useMemo, useState } from "react";
import type { Dataset, GraphDoc } from "../types";
import {
  attributeColumns,
  guessKeyColumn,
  matchAttributes,
  nodeIds,
  readAttributes,
  withAttributes,
} from "../lib/attributes";
import { counted } from "../lib/format";
import { useSeen } from "../useSeen";
import { Dialog } from "./Dialog";
import { Message, TheirName } from "./Message";

export interface JoinedAttributes {
  /** The graph that the answer is about, and what becomes of it. */
  about: GraphDoc;
  next: GraphDoc;
  /** How many columns went to how many nodes, and how many nodes are new. */
  columns: number;
  nodes: number;
  added: number;
}

interface AttributeJoinProps {
  doc: GraphDoc;
  file: Dataset;
  onAdd: (joined: JoinedAttributes) => void;
  onClose: () => void;
}

/** How many ids are named before the rest are counted. */
const NAMED = 3;

function named(ids: Iterable<string>, count: number): string {
  const first: string[] = [];
  for (const id of ids) {
    if (first.length === NAMED) break;
    first.push(`"${id}"`);
  }
  const more = count - first.length;
  return first.join(", ") + (more > 0 ? ` and ${more.toLocaleString()} more` : "");
}

/** How a table with a row for each node goes into the nodes of the graph. */
export function AttributeJoin({ doc, file, onAdd, onClose }: AttributeJoinProps) {
  const seen = useSeen(doc);
  const [sheet, setSheet] = useState(0);
  const given = file.tables[sheet];
  const guessed = useMemo(() => guessKeyColumn(doc, given), [doc, given]);
  const [chosenKey, setChosenKey] = useState<string | null>(null);
  const key = chosenKey ?? guessed;
  const table = useMemo(() => readAttributes(given, key), [given, key]);
  const match = useMemo(() => matchAttributes(doc, table, key), [doc, table, key]);
  const columns = useMemo(() => attributeColumns(doc, table, key), [doc, table, key]);
  const [left, setLeft] = useState<ReadonlySet<string>>(new Set());
  const [addOthers, setAddOthers] = useState(false);

  const going = columns.filter(({ from }) => !left.has(from));
  const ids = useMemo(() => nodeIds(doc), [doc]);
  const { rows, others, repeated } = match;
  const adds = addOthers ? others.size : 0;

  const leave = (name: string, isLeft: boolean) => {
    const next = new Set(left);
    if (isLeft) next.add(name);
    else next.delete(name);
    setLeft(next);
  };

  return (
    <Dialog
      title={
        <>
          Add node attributes from <TheirName name={file.fileName} />
        </>
      }
      onClose={onClose}
      onSubmit={(e) => {
        if (!seen(e)) return;
        onAdd({
          about: doc,
          next: withAttributes(doc, table, match, going, addOthers),
          columns: going.length,
          nodes: rows.size,
          added: adds,
        });
      }}
    >
      {file.tables.length > 1 && (
        <label className="field field-inline">
          <span className="field-label">Sheet</span>
          <select
            className="control"
            value={sheet}
            onChange={(e) => {
              setSheet(Number(e.target.value));
              setChosenKey(null);
              setLeft(new Set());
            }}
          >
            {file.tables.map(({ name }, i) => (
              <option key={name} value={i}>
                {name}
              </option>
            ))}
          </select>
        </label>
      )}
      <label className="field field-inline">
        <span className="field-label">Match by</span>
        <select className="control" value={key} onChange={(e) => setChosenKey(e.target.value)}>
          {given.columns.map(({ name }) => (
            <option key={name}>{name}</option>
          ))}
        </select>
      </label>
      <p className={rows.size === 0 ? "warn" : "join-count"} role="status">
        {rows.size === 0 ? (
          <Message
            text={`No row matches a node. The nodes are ${named(ids, ids.size)}. This column has ${
              others.size === 0 ? "no IDs" : named(others.keys(), others.size)
            }.`}
          />
        ) : (
          `Matches ${rows.size.toLocaleString()} of ${counted(ids.size, "node")}.`
        )}
        {repeated > 0 &&
          ` ${counted(repeated, "row")} ${repeated === 1 ? "repeats" : "repeat"} an ID and will be left out.`}
      </p>
      {rows.size > 0 && others.size > 0 && (
        <label className="check-item">
          <input
            type="checkbox"
            checked={addOthers}
            onChange={(e) => setAddOthers(e.target.checked)}
          />
          <span className="check-name">
            <Message
              text={`Also add ${counted(others.size, "node")} that ${
                others.size === 1 ? "is" : "are"
              } not in the graph: ${named(others.keys(), others.size)}`}
            />
          </span>
        </label>
      )}
      {columns.length > 0 && (
        <fieldset className="join-columns">
          <legend className="field-label">Columns</legend>
          {columns.map(({ from, to, isUpdate }) => (
            <label key={from} className="check-item">
              <input
                type="checkbox"
                checked={!left.has(from)}
                onChange={(e) => leave(from, !e.target.checked)}
              />
              <span className="check-name">
                <TheirName name={from} />
                {isUpdate && <span className="note"> replaces the values there</span>}
                {to !== from && (
                  <span className="note">
                    {" "}
                    added as <TheirName name={to} />
                  </span>
                )}
              </span>
            </label>
          ))}
        </fieldset>
      )}
      <div className="btn-row dialog-actions">
        <button type="button" className="btn btn-quiet" onClick={onClose}>
          Cancel
        </button>
        <button
          type="submit"
          className="btn btn-primary"
          disabled={rows.size === 0 || (going.length === 0 && adds === 0)}
        >
          {going.length === 0 && adds > 0
            ? `Add ${counted(adds, "node")}`
            : `Add ${counted(going.length, "column")}`}
        </button>
      </div>
    </Dialog>
  );
}
