import { useMemo } from "react";
import { counted } from "../lib/format";
import { readableCode, readableText, type CodePart } from "../lib/script/readable";

const written = (parts: CodePart[]) =>
  parts.map(({ text, stands }, i) => (stands ? <mark key={i}>{text}</mark> : text));

/** A name that somebody else gave, which could rearrange the words around it. */
export function TheirName({ name }: { name: string }) {
  return <bdi>{written(readableText(name))}</bdi>;
}

/** Code to be read before it is trusted, numbered by the lines that it runs in. */
export function ScriptCode({ code }: { code: string }) {
  const { lines, count } = useMemo(() => readableCode(code), [code]);
  return (
    <div className="code-view">
      <p className="code-count">{counted(count, "line")}</p>
      <pre tabIndex={0}>
        {lines.map(({ at, parts }) => (
          <span key={at} className="code-line" data-line={at}>
            {written(parts)}
            {"\n"}
          </span>
        ))}
      </pre>
    </div>
  );
}
