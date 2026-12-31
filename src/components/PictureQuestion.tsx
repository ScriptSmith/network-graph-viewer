import type { GraphDoc } from "../types";
import { useSeen } from "../useSeen";
import { Message } from "./Message";

interface PictureQuestionProps {
  /** The graph that it is asked about. */
  doc: GraphDoc;
  /** How many pictures on the web it points at. */
  pictures: number;
  /** The columns in which a script wrote addresses, in words, or nothing. */
  scripted: string;
  onYes: (doc: GraphDoc) => void;
}

/** Asked before a graph's pictures are fetched from the web. */
export function PictureQuestion({ doc, pictures, scripted, onYes }: PictureQuestionProps) {
  const seen = useSeen(doc);
  const one = pictures === 1;
  return (
    <div className="toast" role="status">
      <span>
        This graph points at {pictures} {one ? "picture" : "pictures"} on the web. Loading{" "}
        {one ? "it" : "them"} tells {one ? "that site" : "those sites"} you opened this graph. The
        addresses, and which of them are asked for, can also give away what is in it.
        {scripted !== "" && <Message text={` A script wrote the addresses in ${scripted}.`} />}
      </span>
      <button type="button" className="toast-action" onClick={(e) => seen(e) && onYes(doc)}>
        Load images
      </button>
    </div>
  );
}
