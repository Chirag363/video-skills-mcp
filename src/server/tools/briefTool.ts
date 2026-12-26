import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { z } from "zod";

/** Brief fields shared with create_asset_workspace. */
export const briefFields = {
  audience: z.string().optional().describe("Who the product is for."),
  features: z.array(z.string()).max(6).optional().describe("Main features, most important first. Three is ideal."),
  callToAction: z.string().optional().describe("What the viewer should do, e.g. 'Try it free at acme.com'."),
  music: z.string().optional().describe("Music choice, or 'none'."),
  claims: z
    .array(z.object({ claim: z.string(), source: z.string() }))
    .optional()
    .describe("Every number, comparison or quote used in the video, with where it comes from."),
};

interface Answer {
  field: string;
  question: string;
  given: boolean;
  required: boolean;
}

export function registerBriefTool(server: McpServer): void {
  server.registerTool(
    "review_video_brief",
    {
      title: "Review Video Brief",
      description:
        "Start here for any new video. Pass what the person has already said; it returns what is still missing and the questions to ask. When ready, it returns a summary to show them for approval. Creates nothing.",
      inputSchema: {
        productName: z.string().optional(),
        description: z.string().optional().describe("What the product does, in one or two sentences."),
        ...briefFields,
        logo: z.string().optional().describe("Where the logo comes from, or 'none'."),
        screenshots: z.array(z.string()).optional().describe("Screenshots available. Pass [] if there are none."),
        brandColors: z.array(z.string()).optional().describe("Hex colours, or [] to take them from the logo."),
        references: z.array(z.string()).optional().describe("Videos or images whose style to follow. [] if none."),
        durationSec: z.number().positive().max(600).optional(),
        aspectRatio: z.enum(["16:9", "9:16", "1:1", "4:5"]).optional(),
      },
    },
    async (b) => {
      const answers: Answer[] = [
        { field: "productName", question: "What is the product called?", given: Boolean(b.productName?.trim()), required: true },
        { field: "description", question: "What does it do?", given: Boolean(b.description?.trim()), required: true },
        { field: "audience", question: "Who is it for?", given: Boolean(b.audience?.trim()), required: true },
        { field: "features", question: "What are the three main features to show?", given: Boolean(b.features?.length), required: true },
        { field: "callToAction", question: "What should viewers do at the end?", given: Boolean(b.callToAction?.trim()), required: true },
        { field: "logo", question: "Can you send the logo?", given: Boolean(b.logo?.trim()), required: true },
        { field: "screenshots", question: "Can you send two or three screenshots of the product?", given: b.screenshots !== undefined, required: true },
        { field: "claims", question: "Will the video state any numbers, comparisons or quotes? If so, what is the source of each?", given: b.claims !== undefined, required: true },
        { field: "brandColors", question: "What are your brand colours? Otherwise I will take them from the logo.", given: b.brandColors !== undefined, required: false },
        { field: "references", question: "Is there a video or image whose style you like? I will use it for style only.", given: b.references !== undefined, required: false },
        { field: "durationSec", question: "How long should it be? I suggest 15 seconds.", given: b.durationSec !== undefined, required: false },
        { field: "aspectRatio", question: "Which shape: 16:9 for web, 9:16 for phones, or 1:1? I suggest 16:9.", given: b.aspectRatio !== undefined, required: false },
        { field: "music", question: "Would you like music, and do you have a track you may use?", given: Boolean(b.music?.trim()), required: false },
      ];
      const open = answers.filter((a) => !a.given);
      const ready = !open.some((a) => a.required);
      const unsourced = (b.claims ?? []).filter((c) => !c.source.trim()).map((c) => c.claim);

      const result = {
        ready: ready && unsourced.length === 0,
        missing: open.filter((a) => a.required).map((a) => a.field),
        questions: open.map((a) => a.question),
        unsourcedClaims: unsourced.length ? unsourced : undefined,
        summary: ready
          ? {
              product: `${b.productName}: ${b.description}`,
              audience: b.audience,
              features: b.features,
              callToAction: b.callToAction,
              look: b.brandColors?.length ? b.brandColors.join(", ") : "colours from the logo",
              styleReferences: b.references?.length ? b.references : "none",
              format: `${b.durationSec ?? 15} seconds, ${b.aspectRatio ?? "16:9"}`,
              music: b.music ?? "none",
              claims: b.claims,
            }
          : undefined,
        nextStep: !ready
          ? "Ask the person these questions in one message. Optional ones can be left at the suggestion."
          : unsourced.length
            ? "Ask for a source for each unsourced claim, or drop the claim."
            : "Show the person this summary with a storyboard (time, what is on screen, on-screen text). Render only after they approve it.",
        note:
          b.aspectRatio && b.aspectRatio !== "16:9"
            ? "Motionboard recipes are designed for 1920x1080. Another shape needs its layout rebuilt, not just resized."
            : undefined,
      };
      return { content: [{ type: "text" as const, text: JSON.stringify(result, null, 2) }] };
    }
  );
}
