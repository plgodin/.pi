import type { ExtensionAPI } from "@mariozechner/pi-coding-agent";

export default function (pi: ExtensionAPI) {
  let stashedText: string | undefined;

  pi.registerShortcut("ctrl+s", {
    description: "Stash current prompt",
    handler: async (ctx) => {
      const text = ctx.ui.getEditorText();
      if (text) {
        stashedText = text;
        ctx.ui.setEditorText("");
        ctx.ui.setWidget("stash", [`📋 Stashed: ${text.length > 60 ? text.slice(0, 60) + "…" : text}`]);
        ctx.ui.notify("Prompt stashed", "info");
      } else if (stashedText) {
        // If editor is empty and there's a stash, restore it immediately
        ctx.ui.setEditorText(stashedText);
        stashedText = undefined;
        ctx.ui.setWidget("stash", undefined);
        ctx.ui.notify("Prompt restored", "info");
      }
    },
  });

  pi.on("input", async (_event, ctx) => {
    if (stashedText) {
      const text = stashedText;
      stashedText = undefined;
      ctx.ui.setWidget("stash", undefined);
      // Restore stashed text to editor after this message is sent
      setTimeout(() => ctx.ui.setEditorText(text), 0);
    }
    return { action: "continue" };
  });
}
