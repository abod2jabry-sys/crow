import { NextResponse } from "next/server";
import { serverError } from "@/lib/api-error";
import { writeFile, unlink } from "fs/promises";
import { join } from "path";
import { tmpdir } from "os";
import { exec } from "child_process";
import { promisify } from "util";

const runCmd = promisify(exec);

export async function POST(req) {
  const groqKey = process.env.GROQ_API_KEY;
  if (!groqKey) {
    return NextResponse.json({ error: "GROQ_API_KEY not set" }, { status: 500 });
  }

  try {
    const formData = await req.formData();
    const audioFile = formData.get("audio");
    if (!audioFile) {
      return NextResponse.json({ error: "No audio file" }, { status: 400 });
    }

    // Save webm to temp file
    const buffer = Buffer.from(await audioFile.arrayBuffer());
    const tempWebm = join(tmpdir(), `voice_${Date.now()}.webm`);
    const tempWav = join(tmpdir(), `voice_${Date.now()}.wav`);
    await writeFile(tempWebm, buffer);

    // Convert webm to wav (Groq Whisper needs standard format)
    await runCmd(`ffmpeg -y -i "${tempWebm}" -ac 1 -ar 16000 -acodec pcm_s16le "${tempWav}" 2>/dev/null`);

    // Send to Groq Whisper
    const { stdout } = await runCmd(
      `curl -s https://api.groq.com/openai/v1/audio/transcriptions ` +
      `-H "Authorization: Bearer ${groqKey}" ` +
      `-F "file=@${tempWav}" ` +
      `-F "model=whisper-large-v3" ` +
      `-F "language=ar" ` +
      `-F "response_format=json"`
    );

    // Cleanup temp files
    await unlink(tempWebm).catch(() => {});
    await unlink(tempWav).catch(() => {});

    const resp = JSON.parse(stdout);
    const text = (resp.text || "").trim();

    return NextResponse.json({ text });
  } catch (err) {
    console.error("[voice-transcribe] Error:", err);
    return serverError("voice-transcribe", err);
  }
}
