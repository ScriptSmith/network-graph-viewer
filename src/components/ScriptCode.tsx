import { useMemo } from "react";
import { counted } from "../lib/format";
import { readableCode } from "../lib/script/readable";
import { Parts } from "./Message";

/** Code to be read before it is trusted, numbered by the lines that it runs in. */
export function ScriptCode({ code }: { code: string }) {
  const { lines, count } = useMemo(() => readableCode(code), [code]);
  return (
    <div className="code-view">
      <p className="code-count">{counted(count, "line")}</p>
      <pre tabIndex={0}>
        {lines.map(({ at, parts }) => (
          <span key={at} className="code-line" data-line={at}>
            <Parts of={parts} />
            {"\n"}
          </span>
        ))}
      </pre>
    </div>
  );
}
