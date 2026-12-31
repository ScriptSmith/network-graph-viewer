import { Fragment } from "react";
import { readableName, type CodePart } from "../lib/script/readable";

/** Text as it was read, with a mark on what stands for something in it. */
export function Parts({ of }: { of: CodePart[] }) {
  return of.map(({ text, stands }, i) => (stands ? <mark key={i}>{text}</mark> : text));
}

/** A name that somebody else gave, which could rearrange the words around it. */
export function TheirName({ name }: { name: string }) {
  return (
    <bdi>
      <Parts of={readableName(name)} />
    </bdi>
  );
}

/** The spaces that some languages write in a number, and the ends of lines. */
const OURS = /([\u00a0\u202f\r\n]+)/;

/**
 * Something the app has to say, which can have names from a file in it. They
 * are in quotes, and each is shown the way `TheirName` does. What is between
 * them can still quote a script or another program.
 */
export function Message({ text }: { text: string }) {
  return text
    .split(/("[^"]*")/)
    .map((part, i) =>
      i % 2 === 1 ? (
        <TheirName key={i} name={part} />
      ) : (
        <Fragment key={i}>
          {part
            .split(OURS)
            .map((piece, j) => (j % 2 === 1 ? piece : <Parts key={j} of={readableName(piece)} />))}
        </Fragment>
      ),
    );
}
