import express from "express";
import http from "http";
import path from "path";
import { fileURLToPath } from "url";
import { Server as SocketIOServer } from "socket.io";
import { nanoid } from "nanoid";
import QRCode from "qrcode";
import fs from "fs";

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

const app = express();
app.use(express.json({ limit: "1mb" }));

const server = http.createServer(app);
const io = new SocketIOServer(server, {
  cors: { origin: true, methods: ["GET", "POST"] }
});

const QUIZ_PATH = path.join(__dirname, "data", "quizzes.json");
const quizData = JSON.parse(fs.readFileSync(QUIZ_PATH, "utf-8"));

/*
Session model (in memory)
{
  id,
  createdAt,
  state: "lobby" | "question" | "finished",
  hostSocketId,
  players: Map(socketId => { name, score, answers: Map(qIndex => optionIndex) }),
  currentQuestionIndex,
  questionStartedAt,
  maxPlayers: 30
}
*/
const sessions = new Map();

function safePublicSession(session) {
  return {
    id: session.id,
    state: session.state,
    currentQuestionIndex: session.currentQuestionIndex,
    totalQuestions: quizData.questions.length,
    maxPlayers: session.maxPlayers,
    players: Array.from(session.players.values()).map(p => ({ name: p.name, score: p.score }))
      .sort((a, b) => b.score - a.score)
  };
}

function getJoinUrl(req, sessionId) {
  const base = `${req.protocol}://${req.get("host")}`;
  return `${base}/join/${sessionId}`;
}

function getResultsUrl(req, sessionId) {
  const base = `${req.protocol}://${req.get("host")}`;
  return `${base}/results/${sessionId}`;
}

app.get("/", (req, res) => {
  res.sendFile(path.join(__dirname, "public", "index.html"));
});

app.get("/host", (req, res) => {
  res.sendFile(path.join(__dirname, "public", "host.html"));
});

app.get("/join/:sessionId", (req, res) => {
  res.sendFile(path.join(__dirname, "public", "join.html"));
});

app.get("/results/:sessionId", (req, res) => {
  res.sendFile(path.join(__dirname, "public", "results.html"));
});

app.get("/api/quiz", (req, res) => {
  res.json({ title: quizData.title, totalQuestions: quizData.questions.length, timeLimitSec: quizData.timeLimitSec });
});

app.post("/api/session", (req, res) => {
  const id = nanoid(8).toUpperCase();
  const session = {
    id,
    createdAt: Date.now(),
    state: "lobby",
    hostSocketId: null,
    players: new Map(),
    currentQuestionIndex: -1,
    questionStartedAt: null,
    maxPlayers: 30
  };
  sessions.set(id, session);
  res.json({
    sessionId: id,
    joinUrl: getJoinUrl(req, id),
    resultsUrl: getResultsUrl(req, id)
  });
});

app.get("/api/session/:sessionId/qrcode.png", async (req, res) => {
  const { sessionId } = req.params;
  const session = sessions.get(sessionId);
  if (!session) return res.status(404).send("Unknown session");
  const joinUrl = getJoinUrl(req, sessionId);
  try {
    const png = await QRCode.toBuffer(joinUrl, { type: "png", margin: 1, scale: 8 });
    res.setHeader("Content-Type", "image/png");
    res.send(png);
  } catch (e) {
    res.status(500).send("QR generation failed");
  }
});

app.get("/api/session/:sessionId/results", (req, res) => {
  const { sessionId } = req.params;
  const session = sessions.get(sessionId);
  if (!session) return res.status(404).json({ error: "Unknown session" });

  const total = quizData.questions.length;
  const rows = Array.from(session.players.values())
    .map(p => ({
      name: p.name,
      score: p.score,
      correct: p.score,
      total
    }))
    .sort((a, b) => b.score - a.score);

  res.json({ sessionId, title: quizData.title, totalQuestions: total, players: rows });
});

app.get("/api/session/:sessionId/results.csv", (req, res) => {
  const { sessionId } = req.params;
  const session = sessions.get(sessionId);
  if (!session) return res.status(404).send("Unknown session");

  const total = quizData.questions.length;
  const header = "Name,Correct,Total\n";
  const lines = Array.from(session.players.values())
    .sort((a, b) => b.score - a.score)
    .map(p => `"${p.name.replaceAll('"', '""')}",${p.score},${total}`)
    .join("\n");

  res.setHeader("Content-Type", "text/csv; charset=utf-8");
  res.setHeader("Content-Disposition", `attachment; filename="results_${sessionId}.csv"`);
  res.send(header + lines + "\n");
});

app.use("/public", express.static(path.join(__dirname, "public")));

function emitToHost(session, event, payload) {
  if (session.hostSocketId) io.to(session.hostSocketId).emit(event, payload);
}

function emitToPlayers(session, event, payload) {
  for (const socketId of session.players.keys()) {
    io.to(socketId).emit(event, payload);
  }
}

function currentQuestionPayload(session) {
  const q = quizData.questions[session.currentQuestionIndex];
  return {
    index: session.currentQuestionIndex,
    totalQuestions: quizData.questions.length,
    timeLimitSec: quizData.timeLimitSec,
    question: q.question,
    options: q.options
  };
}

function finishSession(session) {
  session.state = "finished";
  session.currentQuestionIndex = quizData.questions.length - 1;
  emitToPlayers(session, "quiz:finished", safePublicSession(session));
  emitToHost(session, "quiz:finished", safePublicSession(session));
}

io.on("connection", (socket) => {
  socket.on("host:join", ({ sessionId }) => {
    const session = sessions.get(sessionId);
    if (!session) {
      socket.emit("join:error", { message: "Unknown session." });
      return;
    }
    session.hostSocketId = socket.id;
    socket.join(sessionId);
    socket.emit("session:update", safePublicSession(session));
  });

  socket.on("player:join", ({ sessionId, name }) => {
    const session = sessions.get(sessionId);
    if (!session) {
      socket.emit("join:error", { message: "Unknown session." });
      return;
    }
    const cleanName = String(name || "").trim().slice(0, 40);
    if (!cleanName) {
      socket.emit("join:error", { message: "Please enter your name." });
      return;
    }
    if (session.players.size >= session.maxPlayers && !session.players.has(socket.id)) {
      socket.emit("join:error", { message: "Room is full (30 participants)." });
      return;
    }

    session.players.set(socket.id, { name: cleanName, score: 0, answers: new Map() });
    socket.join(sessionId);

    socket.emit("join:ok", { sessionId, name: cleanName, state: session.state });
    emitToHost(session, "session:update", safePublicSession(session));

    if (session.state === "question" && session.currentQuestionIndex >= 0) {
      socket.emit("quiz:question", currentQuestionPayload(session));
    }
    if (session.state === "finished") {
      socket.emit("quiz:finished", safePublicSession(session));
    }
  });

  socket.on("quiz:start", ({ sessionId }) => {
    const session = sessions.get(sessionId);
    if (!session) return;
    if (socket.id !== session.hostSocketId) return;
    if (session.players.size === 0) {
      socket.emit("host:info", { message: "No participants yet." });
      return;
    }

    session.state = "question";
    session.currentQuestionIndex = 0;
    session.questionStartedAt = Date.now();

    emitToPlayers(session, "quiz:question", currentQuestionPayload(session));
    emitToHost(session, "quiz:question", currentQuestionPayload(session));
    emitToHost(session, "session:update", safePublicSession(session));
  });

  socket.on("quiz:next", ({ sessionId }) => {
    const session = sessions.get(sessionId);
    if (!session) return;
    if (socket.id !== session.hostSocketId) return;
    if (session.state !== "question") return;

    const nextIndex = session.currentQuestionIndex + 1;
    if (nextIndex >= quizData.questions.length) {
      finishSession(session);
      return;
    }

    session.currentQuestionIndex = nextIndex;
    session.questionStartedAt = Date.now();

    emitToPlayers(session, "quiz:question", currentQuestionPayload(session));
    emitToHost(session, "quiz:question", currentQuestionPayload(session));
  });

  socket.on("quiz:end", ({ sessionId }) => {
    const session = sessions.get(sessionId);
    if (!session) return;
    if (socket.id !== session.hostSocketId) return;
    finishSession(session);
  });

  socket.on("quiz:answer", ({ sessionId, optionIndex }) => {
    const session = sessions.get(sessionId);
    if (!session) return;
    if (session.state !== "question") return;

    const player = session.players.get(socket.id);
    if (!player) return;

    const qIndex = session.currentQuestionIndex;
    if (player.answers.has(qIndex)) return; // first answer only

    const choice = Number(optionIndex);
    player.answers.set(qIndex, choice);

    const correct = quizData.questions[qIndex].correctIndex;
    const isCorrect = choice === correct;
    if (isCorrect) player.score += 1;

    socket.emit("quiz:answerAck", { qIndex, isCorrect, correctIndex: correct });
    emitToHost(session, "host:answerCount", {
      qIndex,
      answered: Array.from(session.players.values()).filter(p => p.answers.has(qIndex)).length,
      total: session.players.size
    });

    emitToHost(session, "session:update", safePublicSession(session));
  });

  socket.on("disconnect", () => {
    for (const session of sessions.values()) {
      if (session.hostSocketId === socket.id) {
        session.hostSocketId = null;
        continue;
      }
      if (session.players.has(socket.id)) {
        session.players.delete(socket.id);
        emitToHost(session, "session:update", safePublicSession(session));
      }
    }
  });
});

const port = process.env.PORT || 3000;
server.listen(port, "0.0.0.0", () => {
  console.log(`Server listening on ${port}`);
});
