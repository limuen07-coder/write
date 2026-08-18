const express = require("express");
const http = require("http");
const { Server } = require("socket.io");
const crypto = require("crypto");

const app = express();
const server = http.createServer(app);
const io = new Server(server);
app.use(express.static("public"));

const rooms = new Map();
const MAX_PLAYERS = 12;
const MIN_PLAYERS = 2;

function code() {
  return crypto.randomBytes(3).toString("hex").toUpperCase();
}

function makeRoomId() {
  let id;
  do { id = code(); } while (rooms.has(id));
  return id;
}

function publicRoom(room) {
  return {
    code: room.code,
    hostId: room.hostId,
    phase: room.phase,
    round: room.round,
    totalRounds: room.totalRounds,
    players: room.players.map(p => ({
      id: p.id, name: p.name, ready: p.ready, submitted: p.submitted
    }))
  };
}

function emitRoom(room) {
  io.to(room.code).emit("roomState", publicRoom(room));
}

function shuffle(arr) {
  const a = [...arr];
  for (let i = a.length - 1; i > 0; i--) {
    const j = Math.floor(Math.random() * (i + 1));
    [a[i], a[j]] = [a[j], a[i]];
  }
  return a;
}

function startRound(room) {
  room.phase = "writing";
  room.round++;
  room.submissions = new Map();
  room.players.forEach(p => { p.submitted = false; });
  emitRoom(room);

  const prompt = room.round === 1
    ? "写下故事的开头。"
    : "接着你现在拿到的故事继续写。";

  // 发送给每位玩家当前轮次属于他的故事内容
  room.players.forEach(p => {
    const story = room.round > 1
      ? room.stories.find(s => s.currentOwnerId === p.id)
      : null;

    io.to(p.id).emit("roundStarted", {
      round: room.round,
      totalRounds: room.totalRounds,
      prompt,
      story: story ? {
        storyId: story.id,
        segments: story.segments
          .slice()
          .sort((a, b) => a.round - b.round || a.sequence - b.sequence)
          .map(x => ({ authorName: x.authorName, text: x.text }))
      } : null
    });
  });
}

function allSubmitted(room) {
  return room.players.every(p => p.submitted);
}

function distribute(room) {
  const players = room.players;
  const n = players.length;

  // 1. 第一轮：创建所有初始故事，并确立玩家的固定环形传递序列
  if (room.round === 1) {
    // 随机打乱初始传递环，增加派对神秘感
    room.passOrder = shuffle(players.map(p => p.id));
    
    room.stories = players.map((p, i) => ({
      id: crypto.randomUUID(),
      order: i,                 // 保持展示顺序稳定
      originAuthorId: p.id,
      currentOwnerId: p.id,
      segments: [{
        round: 1,
        sequence: 0,
        authorId: p.id,
        authorName: p.name,
        text: room.submissions.get(p.id) || ""
      }]
    }));
  } else {
    // 2. 后续轮次：先把玩家本轮写的内容追加到当前持有的故事中
    players.forEach(p => {
      const story = room.stories.find(s => s.currentOwnerId === p.id);
      if (story) {
        story.segments.push({
          round: room.round,
          sequence: story.segments.length,
          authorId: p.id,
          authorName: p.name,
          text: room.submissions.get(p.id) || ""
        });
      }
    });
  }

  // 3. 为下一轮分配故事（通过固定的环形偏移，保证每个人每轮拿到的故事绝不重复）
  if (room.round < room.totalRounds) {
    const shift = room.round; // 第2轮偏移1位，第3轮偏移2位...
    room.stories.forEach(story => {
      // 找到这个故事初始作者在环中的位置
      const originIndex = room.passOrder.indexOf(story.originAuthorId);
      if (originIndex !== -1) {
        // 沿环传递给下一个玩家
        const nextPlayerId = room.passOrder[(originIndex + shift) % n];
        story.currentOwnerId = nextPlayerId;
      }
    });
  }
}

function revealData(room) {
  return room.stories
    .slice()
    .sort((a, b) => a.order - b.order)
    .map((s, i) => ({
      index: i + 1,
      storyId: s.id,
      segments: s.segments
        .slice()
        .sort((a, b) => a.round - b.round || a.sequence - b.sequence)
        .map(x => ({
          round: x.round,
          authorName: x.authorName,
          text: x.text
        }))
    }));
}

io.on("connection", socket => {
  socket.on("createRoom", ({ name }, cb) => {
    name = String(name || "玩家").trim().slice(0, 24) || "玩家";
    const id = makeRoomId();
    const room = {
      code: id,
      hostId: socket.id,
      phase: "lobby",
      round: 0,
      totalRounds: 0,
      players: [{ id: socket.id, name, ready: false, submitted: false }],
      submissions: new Map(),
      stories: [],
      passOrder: []
    };
    rooms.set(id, room);
    socket.join(id);
    socket.data.room = id;
    cb?.({ ok: true, code: id });
    emitRoom(room);
  });

  socket.on("joinRoom", ({ code, name }, cb) => {
    code = String(code || "").trim().toUpperCase();
    const room = rooms.get(code);
    if (!room) return cb?.({ ok: false, error: "房间不存在。" });
    if (room.phase !== "lobby") return cb?.({ ok: false, error: "游戏已经开始，不能加入。" });
    if (room.players.length >= MAX_PLAYERS) return cb?.({ ok: false, error: "房间已满。" });

    name = String(name || "玩家").trim().slice(0, 24) || "玩家";
    if (room.players.some(p => p.name === name)) {
      name += "·" + Math.floor(Math.random() * 90 + 10);
    }

    room.players.push({ id: socket.id, name, ready: false, submitted: false });
    socket.join(code);
    socket.data.room = code;
    cb?.({ ok: true, code });
    emitRoom(room);
  });

  socket.on("toggleReady", cb => {
    const room = rooms.get(socket.data.room);
    if (!room || room.phase !== "lobby") return;
    const p = room.players.find(p => p.id === socket.id);
    if (!p) return;
    p.ready = !p.ready;
    emitRoom(room);
    cb?.({ ok: true });
  });

  socket.on("startGame", cb => {
    const room = rooms.get(socket.data.room);
    if (!room || room.hostId !== socket.id || room.phase !== "lobby") return;

    if (room.players.length < MIN_PLAYERS) {
      return cb?.({ ok: false, error: `至少需要 ${MIN_PLAYERS} 人。` });
    }
    if (!room.players.every(p => p.ready || p.id === room.hostId)) {
      return cb?.({ ok: false, error: "还有玩家没有准备。" });
    }

    room.totalRounds = room.players.length;
    startRound(room);
    cb?.({ ok: true });
  });

  socket.on("submit", ({ text }, cb) => {
    const room = rooms.get(socket.data.room);
    if (!room || room.phase !== "writing") return;
    const p = room.players.find(p => p.id === socket.id);
    if (!p) return;

    text = String(text || "").trim();
    if (!text) return cb?.({ ok: false, error: "内容不能为空。" });
    if (text.length > 10000) return cb?.({ ok: false, error: "单段最多 10000 个字符。" });

    room.submissions.set(socket.id, text);
    p.submitted = true;
    emitRoom(room);
    cb?.({ ok: true });

    if (allSubmitted(room)) {
      distribute(room);

      if (room.round >= room.totalRounds) {
        room.phase = "reveal";
        io.to(room.code).emit("gameFinished", { stories: revealData(room) });
        emitRoom(room);
      } else {
        io.to(room.code).emit("roundComplete", { nextRound: room.round + 1 });
        setTimeout(() => {
          const current = rooms.get(room.code);
          if (current === room && room.phase === "writing") startRound(room);
        }, 900);
      }
    }
  });

  socket.on("unsubmit", cb => {
    const room = rooms.get(socket.data.room);
    if (!room || room.phase !== "writing") return;
    const p = room.players.find(p => p.id === socket.id);
    if (!p) return;

    if (!p.submitted) return cb?.({ ok: false, error: "当前还没有确认提交。" });
    p.submitted = false;
    emitRoom(room);
    cb?.({ ok: true, text: room.submissions.get(socket.id) || "" });
  });

  socket.on("restartGame", cb => {
    const room = rooms.get(socket.data.room);
    if (!room || room.hostId !== socket.id || room.phase !== "reveal") return;

    room.phase = "lobby";
    room.round = 0;
    room.totalRounds = 0;
    room.submissions = new Map();
    room.stories = [];
    room.passOrder = [];
    room.players.forEach(p => { p.ready = false; p.submitted = false; });

    emitRoom(room);
    io.to(room.code).emit("gameRestarted");
    cb?.({ ok: true });
  });

  socket.on("getReveal", cb => {
    const room = rooms.get(socket.data.room);
    if (!room || room.phase !== "reveal") return;
    cb?.({ ok: true, stories: revealData(room) });
  });

  socket.on("disconnect", () => {
    const code = socket.data.room;
    const room = rooms.get(code);
    if (!room) return;

    room.players = room.players.filter(p => p.id !== socket.id);
    if (room.players.length === 0) {
      rooms.delete(code);
      return;
    }

    if (room.hostId === socket.id) {
      room.hostId = room.players[0].id;
    }

    if (room.phase === "lobby") {
      emitRoom(room);
    } else {
      io.to(code).emit("playerLeft", { name: "一位玩家离开了游戏" });
      emitRoom(room);
    }
  });
});

const PORT = process.env.PORT || 3000;
server.listen(PORT, () => console.log(`Story Party Game listening on ${PORT}`));