import * as fs from "fs";
import * as path from "path";
import { execSync } from "child_process";

const OLLAMA_URL = "http://localhost:11434/api/chat";

async function callOllama(payload) {
  const response = await fetch(OLLAMA_URL, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(payload),
  });

  if(!response.ok) {
    const errorText = await response.text();
    throw new Error(`Ollama API error: ${response.status} ${errorText}`);
  }

  const data = await response.json();
  return data.message?.content || "";
}

function getSubdirectories(rootDir) {
  try {
    const entries = fs.readdirSync(rootDir, { withFileTypes: true });
    return entries.filter(entry => entry.isDirectory()).map(entry => path.join(rootDir, entry.name));
  } catch(error) {
    console.error(`Error reading root directory ${rootDir}:`, error.message);
    return [];
  }
}

function findFiles(dir, patterns, maxCount) {
  const results = [];
  try {
    const entries = fs.readdirSync(dir, { withFileTypes: true });
    for(const entry of entries) {
      if(results.length >= maxCount) break;
      const fullPath = path.join(dir, entry.name);
      if(entry.isFile()) {
        const ext = path.extname(entry.name).toLowerCase();
        if(patterns.includes(ext)) {
          results.push(fullPath);
        }
      }
    }
  } catch(error) {
    console.error(`Error reading directory ${dir}:`, error.message);
  }
  return results;
}

function readFileAsBase64(filePath) {
  try {
    const buffer = fs.readFileSync(filePath);
    return buffer.toString("base64");
  } catch(error) {
    console.error(`Error reading file ${filePath}:`, error.message);
    return null;
  }
}

function readTextFile(filePath) {
  try {
    return fs.readFileSync(filePath, "utf-8");
  } catch(error) {
    console.error(`Error reading text file ${filePath}:`, error.message);
    return null;
  }
}

async function processDirectory(dir) {
  console.log(`\nProcessing: ${dir}`);
  const summaryParts = [];

  // TEXT: README.md
  const readmePath = path.join(dir, "README.md");
  if(fs.existsSync(readmePath)) {
    const readmeContent = readTextFile(readmePath);
    if(readmeContent) {
      try {
        console.log("  Summarizing README.md...");
        const summary = await callOllama({
          model: "qwen3.5:9b",
          messages: [{ role: "user", content: "Summarize in exactly 3 sentences: " + readmeContent }],
          stream: false,
        });
        summaryParts.push(`## Text Summary\n\n${summary.trim()}`);
        console.log("  Text summary done.");
      } catch(error) {
        console.error("  Text summary failed:", error.message);
        summaryParts.push(`## Text Summary\n\nError: ${error.message}`);
      }
    }
  }

  // IMAGES: up to 2 files
  const imageFiles = findFiles(dir, [".png", ".jpg", ".jpeg"], 2);
  if(imageFiles.length > 0) {
    const imageDescriptions = [];
    for(const imageFile of imageFiles) {
      try {
        console.log(`  Describing image: ${path.basename(imageFile)}...`);
        const base64 = readFileAsBase64(imageFile);
        if(base64) {
          const description = await callOllama({
            model: "lfm3-vl:2b",
            messages: [{ role: "user", content: "Describe this image.", images: [base64] }],
            stream: false,
          });
          imageDescriptions.push(`**${path.basename(imageFile)}**: ${description.trim()}`);
          console.log("  Image description done.");
        }
      } catch(error) {
        console.error(`  Image description failed for ${imageFile}:`, error.message);
        imageDescriptions.push(`**${path.basename(imageFile)}**: Error - ${error.message}`);
      }
    }
    if(imageDescriptions.length > 0) {
      summaryParts.push(`## Image Description\n\n${imageDescriptions.join("\n\n")}`);
    }
  }

  // AUDIO: up to 1 file
  const audioFiles = findFiles(dir, [".wav", ".mp3"], 1);
  if(audioFiles.length > 0) {
    const audioFile = audioFiles[0];
    try {
      console.log(`  Transcribing audio: ${path.basename(audioFile)}...`);
      const base64 = readFileAsBase64(audioFile);
      if(base64) {
        const transcript = await callOllama({
          model: "lfm3-audio:latest",
          messages: [{ role: "user", content: "Transcribe this audio.", images: [base64] }],
          stream: false,
        });
        summaryParts.push(`## Audio Transcript\n\n**${path.basename(audioFile)}**: ${transcript.trim()}`);
        console.log("  Audio transcript done.");
      }
    } catch(error) {
      console.error(`  Audio transcription failed for ${audioFile}:`, error.message);
      summaryParts.push(`## Audio Transcript\n\n**${path.basename(audioFile)}**: Error - ${error.message}`);
    }
  }

  // Write summary file
  if(summaryParts.length > 0) {
    const outputPath = path.join(dir, ".sweep_summary.md");
    const content = summaryParts.join("\n\n---\n\n");
    try {
      fs.writeFileSync(outputPath, content, "utf-8");
      console.log(`  Written: ${outputPath}`);
    } catch(error) {
      console.error(`  Failed to write summary:`, error.message);
    }
  } else {
    console.log("  No content to summarize.");
  }
}

async function main() {
  const rootDir = process.argv[2];

  if(!rootDir) {
    console.error("Usage: node tools/multi-modal-sweep.js <root-directory>");
    process.exit(1);
  }

  const absoluteRoot = path.resolve(rootDir);

  if(!fs.existsSync(absoluteRoot)) {
    console.error(`Root directory does not exist: ${absoluteRoot}`);
    process.exit(1);
  }

  console.log(`Starting multi-modal sweep on: ${absoluteRoot}`);

  const subdirs = getSubdirectories(absoluteRoot);
  console.log(`Found ${subdirs.length} subdirectories.`);

  for(const dir of subdirs) {
    await processDirectory(dir);
  }

  console.log("\nSweep complete.");
}

main().catch(error => {
  console.error("Fatal error:", error);
  process.exit(1);
});
