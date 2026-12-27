import type { Assert, Catalog, Exact } from "../../core/types";
import type { Spec } from "./spec";

const messages = {
  interests: "Research interests",
  model: "Connect a model",
  track: "Track venues",
  accountFailed:
    "Couldn’t save account settings. Check authorization and try again.",
  ollamaFailed: "Couldn’t save local Ollama settings. Try again.",
  dev: "Development mode: keys are stored in the local development folder because the desktop keychain is unavailable.",
  apiFailed: "Couldn’t enable the API model. Try again.",
  modelFailed:
    "Couldn’t save model settings. Check the key and endpoint and try again.",
  issn: "Check the ISSN and checksum ({value}). Use seven digits followed by a digit or X.",
  tracked: "Venues now tracked: {total}",
  trackFailed:
    "Couldn’t save tracked venues. Check your selections and try again.",
  label: "openFOLIO quick setup in 3 steps",
  title: "Quick setup in 3 steps",
  later: "Set up later",
  steps: "Setup steps",
  stepOne: "Step 1. What do you research?",
  intro:
    "We’ll use your model and the public OpenAlex / Crossref indexes to recommend and verify 15–25 core venues.",
  areas: "Research areas (English and Chinese supported)",
  areaField: "Research areas for setup",
  placeholder: "For example, climate modeling",
  privacy: "How tracking works",
  policy:
    "openFOLIO tracks public paper titles and abstracts. It never purchases PDFs automatically. Your library stays on this device. Online searches, cloud models and cloud backups send relevant data as needed.",
  stepTwo: "Step 2. Connect a model (optional)",
  models:
    "Use a Google Antigravity, OpenAI Codex, Gemini CLI or Claude CLI account, an API key stored in the system keychain, or local Ollama. Choose fast and deep models independently in Settings.",
  stepThree: "Step 3. Confirm tracked venues",
  verified:
    "Verified venues are selected by default. For venues without an ISSN, you can enable tracking manually or enter an ISSN.",
  only: "Track only the selected venues and turn off starter examples",
  skip: "Skip setup",
  next: "Next · Connect a model",
  previous: "Back",
  local: "Skip and match locally",
  saving: "Saving settings…",
  recommend: "Recommend and verify venues",
  cancel: "Cancel and go back",
  back: "Go back and edit",
  again: "Recommend again",
  progress: "Saving…",
  start: "Start tracking selected venues ({total})",
  climate: "Climate modeling",
  climateTopic: "Climate models and projections",
  economics: "Macroeconomics",
  economicsTopic: "Monetary policy and economic growth",
  imaging: "Medical imaging AI",
  imagingTopic: "AI for medical image analysis",
  energy: "Energy and climate policy",
  energyTopic: "Energy transition and carbon emissions policy",
} as const satisfies Catalog<Spec>;
export type Check = Assert<Exact<Spec, typeof messages>>;
export default messages;
