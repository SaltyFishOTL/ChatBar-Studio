import { useState } from "react";
import { createRoot } from "react-dom/client";
import { prepareGuidance } from "../src/api/novelai";
import { assetBlob, putAsset, saveState } from "../src/data/db";
import { canvas, canvasBlob } from "../src/domain/images";
import { draftDefaults, settingsDefaults } from "../src/domain/types";
import { GuidanceEditor } from "../src/ui/Guidance";
import { StudioProvider, useStudio } from "../src/ui/store";
import "../src/ui/styles.css";

function check(condition: unknown, message: string): asserts condition {
  if (!condition) throw Error(message);
}

async function waitFor(condition: () => unknown, message: string) {
  const deadline = performance.now() + 10000;
  while (performance.now() < deadline) {
    if (condition()) return;
    await new Promise((resolve) => setTimeout(resolve, 25));
  }
  throw Error(message);
}

async function runInpaintRegression() {
  const originalFetch = window.fetch;
  const fixtures: Record<string, object> = {
    "/data/prompts.json": { DEFAULT_CHARACTER_NAI_NEGATIVE_PROMPT: "synthetic negative" },
    "/data/styles.json": { cards: [], support: {} },
    "/data/style-metadata.json": {},
  };
  window.fetch = (input, init) => {
    const url = new URL(input instanceof Request ? input.url : String(input), location.href);
    if (url.origin !== location.origin) return Promise.reject(Error("External requests blocked"));
    if (url.pathname in fixtures) return Promise.resolve(Response.json(fixtures[url.pathname]));
    if (url.pathname.startsWith("/data/")) return Promise.reject(Error("Bundled assets blocked"));
    return originalFetch(input, init);
  };

  const host = document.createElement("div");
  document.body.append(host);
  const root = createRoot(host);
  let studio: ReturnType<typeof useStudio> | undefined;
  function TestEditor() {
    studio = useStudio();
    const [open, setOpen] = useState(true);
    return open ? <GuidanceEditor onClose={() => setOpen(false)} />
      : <button onClick={() => setOpen(true)}>重新打开测试画布</button>;
  }
  const hasText = (text: string) => document.body.textContent?.includes(text);
  const button = (text: string) => {
    const item = [...document.querySelectorAll("button")].find((element) => element.textContent?.trim() === text);
    check(item, `Missing action: ${text}`);
    item.click();
  };
  const paintAt = (x: number, y: number) => {
    const stage = document.querySelector<HTMLElement>(".guidance-stage");
    const image = stage?.querySelector("canvas");
    check(stage && image, "Missing inpaint canvas");
    const rect = image.getBoundingClientRect();
    const capture = stage.setPointerCapture;
    stage.setPointerCapture = () => {};
    try {
      for (const type of ["pointerdown", "pointerup"]) {
        stage.dispatchEvent(new PointerEvent(type, {
          bubbles: true, pointerId: 1,
          clientX: rect.left + x * rect.width, clientY: rect.top + y * rect.height,
        }));
      }
    } finally {
      stage.setPointerCapture = capture;
    }
  };
  const tool = (value: string) => {
    const select = document.querySelector<HTMLSelectElement>('select[aria-label="重绘工具"]');
    check(select, "Missing inpaint tool selector");
    select.value = value;
    select.dispatchEvent(new Event("change", { bubbles: true }));
  };
  const waitForCanvas = () => waitFor(() => {
    const image = document.querySelector<HTMLCanvasElement>(".guidance-stage canvas");
    return image?.width === 1024 && image.getBoundingClientRect().width > 0;
  }, "Inpaint canvas failed to initialize");

  try {
    const settings = settingsDefaults("synthetic negative");
    const draft = draftDefaults("synthetic negative");
    const synthetic = canvas(1024, 1024);
    const context = synthetic.getContext("2d")!;
    context.fillStyle = "gray";
    context.fillRect(0, 0, 1024, 1024);
    draft.base = "synthetic image";
    draft.guidance.action = "infill";
    draft.guidance.base = await putAsset(await canvasBlob(synthetic));
    await saveState("settings", settings);
    await saveState("draft", draft);
    root.render(<StudioProvider><TestEditor /></StudioProvider>);
    await waitForCanvas();

    paintAt(.5, .5);
    await waitFor(() => hasText("已按蒙版自动框选") && document.querySelector(".focus-region"), "Auto focus did not follow paint");
    paintAt(.012, .5);
    await waitFor(() => hasText("蒙版太靠近图边"), "Edge warning missing");
    tool("erase");
    await waitFor(() => document.querySelector<HTMLSelectElement>('select[aria-label="重绘工具"]')?.value === "erase", "Eraser unavailable");
    paintAt(.012, .5);
    await waitFor(() => hasText("已按蒙版自动框选"), "Edge warning did not clear after erasing");
    tool("brush");
    await new Promise((resolve) => requestAnimationFrame(resolve));
    paintAt(.15, .15);
    paintAt(.85, .85);
    await waitFor(() => hasText("涂抹范围太广或太分散"), "Separated paint warning missing");
    button("切换普通重绘");
    await waitFor(() => hasText("普通重绘 · 整张画布作为上下文"), "Switch to standard inpaint failed");
    check(!document.querySelector(".focus-region"), "Focus overlay leaked into standard inpaint");
    paintAt(.7, .7);
    button("完成");
    await waitFor(() => !!studio?.draft.guidance.mask && studio.draft.guidance.inpaintMode === "standard", "Standard mask was not saved");
    check(studio, "Missing studio state");
    await studio.flushSaves();
    const prepared = await prepareGuidance(studio.draft, settings, new AbortController().signal);
    check(prepared.width === 1024 && prepared.height === 1024, "Standard inpaint did not use the full canvas");
    check(prepared.parameters.add_original_image === false && typeof prepared.parameters.mask === "string", "Invalid inpaint request");
    const storedMask = await createImageBitmap(await assetBlob(studio.draft.guidance.mask));
    context.drawImage(storedMask, 0, 0);
    storedMask.close();
    for (const [x, y] of [[.5, .5], [.15, .15], [.85, .85], [.7, .7]]) {
      check(context.getImageData(Math.floor(x * 1024), Math.floor(y * 1024), 1, 1).data[0] === 255, "Paint was lost after switching");
    }
    check(context.getImageData(12, 512, 1, 1).data[0] === 0, "Erased paint returned");
    await waitFor(() => hasText("重新打开测试画布"), "Editor did not close after saving");
    button("重新打开测试画布");
    await waitForCanvas();
    await waitFor(() => hasText("普通重绘 · 整张画布作为上下文"), "Saved mode was not restored");
    return ["automatic focus and edge recovery", "spread warning", "switch keeps and saves paint", "standard request uses full canvas", "saved mode reopens"];
  } finally {
    root.unmount();
    host.remove();
    window.fetch = originalFetch;
  }
}

const result = document.querySelector<HTMLElement>("#result")!;
runInpaintRegression().then(
  (passed) => { result.textContent = `PASS (${passed.length})\n${passed.join("\n")}`; },
  (error: unknown) => { result.textContent = `FAIL\n${String(error)}`; },
);
