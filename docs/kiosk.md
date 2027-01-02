# Kiosk mode

Kiosk mode shows a graph inside another web page, or on a screen that visitors use. Nobody can bring data into a kiosk from inside it. The graph comes from the kiosk's address or from the page around it.

- [Steps](#steps)
- [Options](#options)
- [Choosing the graph](#choosing-the-graph)
- [Controlling a kiosk from your page](#controlling-a-kiosk-from-your-page)
- [Messages to the app](#messages-to-the-app)
- [Messages from the app](#messages-from-the-app)
- [Errors](#errors)
- [Hosting a copy](#hosting-a-copy)

## Steps

Add `kiosk=<step>` to the app's address, as in `https://network-graph-viewer.adsm.dev/?kiosk=touch`. There are four steps, and each has all that the one before it has.

| Step      | What is there                                                                                                                                                               |
| --------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `display` | The graph alone, which can't be touched. The page around it controls it                                                                                                     |
| `touch`   | Pan, zoom, drag, and tap to select a node                                                                                                                                   |
| `panels`  | Find, fit, re-run layout and the View menu, the legend, the timeline and the details panel. Several nodes can be selected                                                   |
| `app`     | The whole app, with the data table, filters, style, measures, export, undo and keyboard shortcuts, but no way to bring data in. Selected nodes can be shown alone or hidden |

`1`, `true`, `yes`, `on`, `view` and an empty value mean `touch`. Any word that isn't known means `display`. With `0`, `false`, `no` or `off` the page is the ordinary app.

At `panels`, visitors can change what is shown: they can filter from the legend, the timeline and the details panel, pin nodes, and add a column of distances from a node. There is no undo at that step, but each of these can be turned off where it was turned on.

At every step, a node that is selected gets a small card with its name and its neighbours while the details panel is closed.

## Options

| Option                            | Effect                                                                                                                                                                                                                                                                                                           |
| --------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `theme=light`, `dark`, `auto`     | The theme to start with. `auto` follows the visitor's system. Without this option it is dark                                                                                                                                                                                                                     |
| `renderer=svg`, `canvas`, `webgl` | Draws every graph with that renderer. Without this option the app picks one by the size of each graph                                                                                                                                                                                                            |
| `card=0`                          | Leaves out the card for the selected node, so that your page can show its own                                                                                                                                                                                                                                    |
| `expand=1`, `expand=0`            | Whether a double tap on a node narrows the graph to the node and its neighbours. Without this option it does so at `panels` and `app`, where the details panel can undo it, and not at the steps below those. A visitor can't undo it at `touch`, so with `expand=1` there your page has to open the graph again |

The step and the options are read once, when the page loads. They can be in the query (`?kiosk=touch&theme=light`) or in the fragment (`#kiosk=touch&theme=light`). The fragment wins if both have the same one.

A kiosk saves nothing in the browser, so reloading it clears whatever the last visitor did.

## Choosing the graph

The address can hold the graph. `#data=…` is the end of a link made with "Copy link" in the app's Export tab, and `?gist=…` is the id of a GitHub gist:

```
https://network-graph-viewer.adsm.dev/?kiosk=touch#data=…
https://network-graph-viewer.adsm.dev/?kiosk=touch&gist=…
```

Your page can also send a graph, as described below.

A graph whose node images are links to the web asks before it loads them, and only the `app` step shows that question. For the other steps, put the images in the graph itself, as data URIs or SVG. The shipped `toolchain` network is an exception: it loads its logos from cdn.simpleicons.org at any step, without asking.

## Controlling a kiosk from your page

Your page and the app talk with `postMessage`. Every message is an object with `ngv: 1` and a `type`. The app takes messages from its parent window only. This page opens one of the shipped networks and logs the nodes that are selected:

```html
<!doctype html>
<iframe
  id="graph"
  src="https://network-graph-viewer.adsm.dev/?kiosk=touch"
  width="800"
  height="600"
></iframe>

<script>
  const app = "https://network-graph-viewer.adsm.dev";
  const frame = document.getElementById("graph");
  const send = (message) => frame.contentWindow.postMessage({ ngv: 1, ...message }, app);

  window.addEventListener("message", ({ source, data }) => {
    if (source !== frame.contentWindow || data?.ngv !== 1) return;
    if (data.type === "ready") send({ type: "sample", id: "supervision" });
    if (data.type === "select") console.log("selected", data.id, data.neighbors);
    if (data.type === "error") console.error(data.message);
  });
</script>
```

Wait for `ready` before you send anything. If your page may have missed it, send `ping`, which is answered with another.

## Messages to the app

| `type`   | Other fields   | Effect                                                                                                                                                                                                                                   |
| -------- | -------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `load`   | `workspace`    | Opens a workspace: the text of a `.ngv.json` file, or the object it parses to                                                                                                                                                            |
| `link`   | `payload`      | Opens the part of a link after `#data=`                                                                                                                                                                                                  |
| `sample` | `id`           | Opens a shipped network. `ready` lists the ids                                                                                                                                                                                           |
| `select` | `id`, `center` | Selects the node with that id, which has to be text, or clears the selection if `id` is null. If the graph has no such node, the selection is cleared and an `error` is sent. The node is moved to the centre unless `center` is `false` |
| `fit`    |                | Fits the graph to the window                                                                                                                                                                                                             |
| `reheat` |                | Runs the layout again from where the nodes are                                                                                                                                                                                           |
| `layout` | `id`           | Changes the layout: `force`, `forceatlas2`, `gpu`, `hierarchy`, `radial`, `circle`, `grid` or `circlepack`. `gpu` needs the WebGL renderer and is `force` without it                                                                     |
| `theme`  | `theme`        | Changes the theme: `light`, `dark` or `auto`                                                                                                                                                                                             |
| `ping`   |                | Asks for `ready`                                                                                                                                                                                                                         |

A workspace, as text, or a payload can be up to 33,554,432 characters long (32 × 1024 × 1024).

A `link` takes a moment to unpack. If you send another graph before it has opened, the link is dropped and there is no `loaded` for it.

The app ignores a message that isn't one of these, and sends no error for it.

## Messages from the app

| `type`     | Other fields                         | When it is sent                                                                                                                                                          |
| ---------- | ------------------------------------ | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| `ready`    | `samples`                            | Once when the app has started, and for each `ping`. `samples` is the ids of the shipped networks                                                                         |
| `loaded`   | `nodes`, `edges`                     | For each graph that opens, and whenever a filter or an edit changes how many nodes or edges there are                                                                    |
| `select`   | `id`, `label`, `degree`, `neighbors` | When the selected node changes. `neighbors` has the labels of up to 24 neighbours. `id` is null when nothing is selected, as in the one that is sent when the app starts |
| `activity` |                                      | While a pointer is pressed or moved over the app, at most four times a second, since your page can't see events inside the frame                                         |
| `error`    | `message`                            | See below                                                                                                                                                                |

## Errors

One `error` is sent for each `load`, `link`, `sample`, `select`, `layout` or `theme` that can't be carried out, and when the graph in the kiosk's own address won't open.

One is also sent when drawing the graph fails, which can be some time after its `loaded`. Nothing is on screen then, and the next `load`, `link` or `sample` opens as usual.

## Hosting a copy

`pnpm build:kiosk` in a clone of this repository writes a build to `dist-kiosk/`. It works from any folder of a site, and is smaller than the full build because it leaves out the engine for large files, which a kiosk doesn't use. It still needs `kiosk=<step>` in its address.

The protocol is in [`src/lib/hostBridge.ts`](../src/lib/hostBridge.ts), and the address options are in [`src/lib/kiosk.ts`](../src/lib/kiosk.ts).
