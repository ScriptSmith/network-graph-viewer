import { parseFile } from "../parse";
import { FIXTURE_DATASET, runContract } from "./contract";
import { nativeSource } from "./native";
import { runTextContract } from "./textContract";

runContract("native", async () => nativeSource(FIXTURE_DATASET));
runTextContract("native", async (file) => nativeSource(await parseFile(file)));
