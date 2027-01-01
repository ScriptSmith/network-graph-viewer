import type { GraphDoc } from "../types";
import { useSeen } from "../useSeen";
import { counted } from "../lib/format";
import { Message } from "./Message";

interface PictureQuestionProps {
  /** The graph that it is asked about. */
  doc: GraphDoc;
  /** How many pictures on the web it points at. */
  pictures: number;
  /** The hosts that have them. */
  hosts: string[];
  /** The columns in which a script wrote addresses, in words, or nothing. */
  scripted: string;
  onYes: (doc: GraphDoc) => void;
  onNo: () => void;
}

/** Asked before a graph's pictures are fetched from the web. */
export function PictureQuestion({
  doc,
  pictures,
  hosts,
  scripted,
  onYes,
  onNo,
}: PictureQuestionProps) {
  const seen = useSeen(doc);
  const one = hosts.length === 1;
  const from = one ? hosts[0] : `${hosts.length} sites`;
  return (
    <div className="toast" role="status">
      <span>
        <Message text={`Load ${counted(pictures, "image")} from ${from}?`} />{" "}
        {one ? "That site" : "Those sites"} will see that you opened this graph, and the image
        addresses can reveal what is in it.
        {scripted !== "" && <Message text={` A script wrote the addresses in ${scripted}.`} />}
      </span>
      <button type="button" className="toast-action" onClick={(e) => seen(e) && onYes(doc)}>
        Load images
      </button>
      <button type="button" className="toast-action" onClick={onNo}>
        Don&apos;t load
      </button>
    </div>
  );
}
