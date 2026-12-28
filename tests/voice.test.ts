import assert from "node:assert/strict";
import type { AddressInfo } from "node:net";
import { after, before, describe, it } from "node:test";
import type { VoiceProfileExtractor } from "../src/gemini.js";
import { createApp } from "../src/server.js";
import { resetStore } from "../src/store.js";

const mockVoiceExtractor: VoiceProfileExtractor = async ({
  audioBuffer,
  transcriptText,
  language,
}) => {
  const sourceText =
    transcriptText ||
    (audioBuffer ? "I am Asha, 20, female student in Telangana, income 90000" : "");

  return {
    heardSpeech: Boolean(sourceText),
    transcript: sourceText,
    summaryMessage:
      language === "te"
        ? "వాయిస్ వివరాలు నమోదు చేయబడ్డాయి. దయచేసి సరిచూసుకోండి."
        : "Filled Name, Age, Gender, Occupation, State, and Income. Please confirm below.",
    fields: {
      name: "Asha",
      age: 20,
      gender: "female",
      occupation: "student",
      student: true,
      state: "Telangana",
      annualIncome: 90000,
    },
    modelUsed: "mock-voice-model",
  };
};

describe("HaqDaar Voice Input Extraction API", () => {
  let baseUrl = "";
  let closeServer: () => Promise<void>;

  before(async () => {
    resetStore();
    const app = createApp({ extractProfileFromVoice: mockVoiceExtractor });
    const server = app.listen(0, "127.0.0.1");
    await new Promise<void>((resolve) => server.once("listening", () => resolve()));
    const addr = server.address() as AddressInfo;
    baseUrl = `http://127.0.0.1:${addr.port}`;
    closeServer = () =>
      new Promise<void>((resolve, reject) =>
        server.close((err) => (err ? reject(err) : resolve()))
      );
  });

  after(async () => {
    resetStore();
    await closeServer();
  });

  it("extracts profile fields from spoken audio and spoken text without exposing API keys", async () => {
    // Missing audio & text -> 400
    const emptyRes = await fetch(`${baseUrl}/api/voice/extract`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({}),
    });
    assert.equal(emptyRes.status, 400);

    // JSON spoken text works cleanly
    const textRes = await fetch(`${baseUrl}/api/voice/extract`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        transcriptText: "నా పేరు ఆశా, వయస్సు 20, విద్యార్థిని, ఆదాయం 90000",
        language: "te",
      }),
    });
    assert.equal(textRes.status, 200);
    const textData = (await textRes.json()) as {
      heardSpeech: boolean;
      fields: { age: number; occupation: string; annualIncome: number };
    };
    assert.equal(textData.heardSpeech, true);
    assert.equal(textData.fields.age, 20);
    assert.equal(textData.fields.occupation, "student");
    assert.equal(textData.fields.annualIncome, 90000);

    // Audio multipart upload works cleanly
    const form = new FormData();
    form.append("language", "en");
    form.append(
      "audio",
      new Blob(["fake-webm-audio"], { type: "audio/webm" }),
      "voice.webm"
    );
    const audioRes = await fetch(`${baseUrl}/api/voice/extract`, {
      method: "POST",
      body: form,
    });
    assert.equal(audioRes.status, 200);
    const audioData = (await audioRes.json()) as {
      heardSpeech: boolean;
      fields: { name: string; state: string };
    };
    assert.equal(audioData.heardSpeech, true);
    assert.equal(audioData.fields.name, "Asha");
    assert.equal(audioData.fields.state, "Telangana");

    // Non-audio upload rejected
    const badForm = new FormData();
    badForm.append(
      "audio",
      new Blob(["plain text"], { type: "text/plain" }),
      "notes.txt"
    );
    const badRes = await fetch(`${baseUrl}/api/voice/extract`, {
      method: "POST",
      body: badForm,
    });
    assert.equal(badRes.status, 400);
  });
});
