import { SAMPLES, type SampleNetwork } from "../samples";

/**
 * The shipped networks as a ruled list, so it reads as a short menu next to
 * the file controls instead of competing with them.
 */
export function SampleList({ onPick }: { onPick: (network: SampleNetwork) => void }) {
  return (
    <div className="sample-links">
      {SAMPLES.map((network) => (
        <button
          key={network.id}
          type="button"
          className="sample-link"
          onClick={() => onPick(network)}
          title={network.blurb}
        >
          <span className="sample-link-name">{network.name}</span>
          <span className="sample-link-size">{network.nodeCount.toLocaleString()} nodes</span>
        </button>
      ))}
    </div>
  );
}
