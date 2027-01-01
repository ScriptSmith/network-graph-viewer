import { useEffect, useState } from "react";
import { Dialog } from "./Dialog";

export type ImageFormat = "png" | "svg";

export interface ImageChoices {
  legend: boolean;
  transparent: boolean;
  scale?: number;
}

interface ImageExportProps {
  /** Whether the renderer that is up can write one, which only the SVG one can. */
  svg: boolean;
  /** Whether there is a legend to put beside the graph. */
  hasLegend: boolean;
  /** The size in pixels of a picture at each scale on offer, the largest first. */
  sizesFor: (legend: boolean) => { scale: number; width: number; height: number }[];
  preview: (choices: ImageChoices & { longestSide: number }) => Promise<Blob | null>;
  onSave: (format: ImageFormat, choices: ImageChoices) => void;
  onClose: () => void;
}

/** The longest side of the preview, in pixels: twice what it is shown at. */
const PREVIEW_SIDE = 960;

export function ImageExport({
  svg,
  hasLegend,
  sizesFor,
  preview,
  onSave,
  onClose,
}: ImageExportProps) {
  const [format, setFormat] = useState<ImageFormat>("png");
  const [withLegend, setWithLegend] = useState(true);
  const [transparent, setTransparent] = useState(false);
  const [sizeIndex, setSizeIndex] = useState<number | null>(null);
  const [picture, setPicture] = useState<string | null>(null);
  const [hasFailed, setHasFailed] = useState(false);
  const legend = hasLegend && withLegend;
  const sizes = sizesFor(legend);
  // Twice the size of the screen, unless that is more than there is.
  const usual = Math.max(
    0,
    sizes.findIndex(({ scale }) => scale <= 2),
  );
  const chosen = sizes[sizeIndex ?? usual] ?? sizes[0];

  useEffect(() => {
    let url: string | null = null;
    let isGone = false;
    preview({ legend, transparent, longestSide: PREVIEW_SIDE }).then(
      (blob) => {
        if (isGone || blob === null) return;
        url = URL.createObjectURL(blob);
        setPicture(url);
        setHasFailed(false);
      },
      () => {
        if (!isGone) setHasFailed(true);
      },
    );
    return () => {
      isGone = true;
      if (url !== null) URL.revokeObjectURL(url);
    };
  }, [preview, legend, transparent]);

  return (
    <Dialog
      title="Export image"
      onClose={onClose}
      onSubmit={() => onSave(format, { legend, transparent, scale: chosen?.scale ?? 1 })}
    >
      <div className={transparent ? "image-preview image-preview-clear" : "image-preview"}>
        {hasFailed ? (
          <p className="hint">The preview could not be drawn.</p>
        ) : (
          picture !== null && <img src={picture} alt="Preview of the image" />
        )}
      </div>
      <label className="field field-inline">
        <span className="field-label">Format</span>
        <select
          className="control"
          value={format}
          onChange={(e) => setFormat(e.target.value as ImageFormat)}
        >
          <option value="png">PNG</option>
          <option value="svg" disabled={!svg}>
            {svg ? "SVG" : "SVG (needs the SVG renderer)"}
          </option>
        </select>
      </label>
      {format === "png" && (
        <label className="field field-inline">
          <span className="field-label">Size</span>
          <select
            className="control"
            value={sizeIndex ?? usual}
            onChange={(e) => setSizeIndex(Number(e.target.value))}
          >
            {sizes.map(({ width, height }, i) => (
              <option key={i} value={i}>
                {width.toLocaleString()} × {height.toLocaleString()} px
              </option>
            ))}
          </select>
        </label>
      )}
      {hasLegend && (
        <label className="check-item">
          <input
            type="checkbox"
            checked={withLegend}
            onChange={(e) => setWithLegend(e.target.checked)}
          />
          <span className="check-name">Include the legend</span>
        </label>
      )}
      <label className="check-item">
        <input
          type="checkbox"
          checked={transparent}
          onChange={(e) => setTransparent(e.target.checked)}
        />
        <span className="check-name">Transparent background</span>
      </label>
      <div className="btn-row dialog-actions">
        <button type="button" className="btn btn-quiet" onClick={onClose}>
          Cancel
        </button>
        <button type="submit" className="btn btn-primary">
          Save {format.toUpperCase()}
        </button>
      </div>
    </Dialog>
  );
}
