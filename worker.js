
export default {
  async fetch(request, env) {
    const url = new URL(request.url);

    if (url.pathname === "/ws") {
      if (request.headers.get("Upgrade") !== "websocket") {
        return new Response("WebSocket gerekli", { status: 426 });
      }

      const room = env.ROOM.get(
        env.ROOM.idFromName("viceball-room")
      );

      return room.fetch(request);
    }

    return env.ASSETS.fetch(request);
  }
};

export class Room {
  constructor(state) {
    this.state = state;
    this.clients = new Map();
    this.players = {};
    this.nextId = 1;

    this.ball = { x: 480, y: 270, vx: 0, vy: 0 };
    this.redScore = 0;
    this.blueScore = 0;
    this.goalMessage = "";
    this.goalTimer = 0;
    this.lastTouch = null;
    this.loop = null;
  }

  startLoop() {
    if (this.loop) return;

    this.loop = setInterval(() => this.update(), 1000 / 30);
  }

  stopLoop() {
    if (this.loop) {
      clearInterval(this.loop);
      this.loop = null;
    }
  }

  async fetch(request) {
    const redCount = Object.values(this.players)
      .filter(p => p.team === "red").length;

    const blueCount = Object.values(this.players)
      .filter(p => p.team === "blue").length;

    if (redCount >= 5 && blueCount >= 5) {
      return new Response("Oda dolu! Maçta 10 oyuncu var.", {
        status: 403
      });
    }

    const pair = new WebSocketPair();
    const client = pair[0];
    const server = pair[1];

    const id = String(this.nextId++);
    const team = redCount <= blueCount ? "red" : "blue";
    const teamCount = team === "red" ? redCount : blueCount;

    this.players[id] = {
      id,
      name: "Oyuncu " + id,
      team,
      x: team === "red" ? 180 : 780,
      y: 90 + teamCount * 90,
      up: false,
      down: false,
      left: false,
      right: false,
      shoot: false,
      shootCooldown: 0,
      moveX: 0,
      moveY: 0
    };

    server.accept();
    this.clients.set(id, server);

    server.send(JSON.stringify({
      type: "welcome",
      id,
      team
    }));

    server.addEventListener("message", event => {
      try {
        const data = JSON.parse(event.data);
        const p = this.players[id];

        if (!p) return;

        if (data.type === "input") {
          p.up = !!data.up;
          p.down = !!data.down;
          p.left = !!data.left;
          p.right = !!data.right;
          p.shoot = !!data.shoot;
        }

        if (data.type === "name") {
          p.name = String(data.name || "Oyuncu")
            .replace(/[<>]/g, "")
            .slice(0, 14);
          this.broadcast();
        }
      } catch {}
    });

    const removePlayer = () => {
      if (!this.players[id]) return;

      this.clients.delete(id);
      delete this.players[id];

      if (this.lastTouch === id) this.lastTouch = null;

      if (this.clients.size === 0) {
        this.stopLoop();
      } else {
        this.broadcast();
      }
    };

    server.addEventListener("close", removePlayer);
    server.addEventListener("error", removePlayer);

    this.startLoop();
    this.broadcast();

    return new Response(null, {
      status: 101,
      webSocket: client
    });
  }

  update() {
    const players = Object.values(this.players);

    // OYUNCU HAREKETİ
    for (const p of players) {
      let dx = Number(p.right) - Number(p.left);
      let dy = Number(p.down) - Number(p.up);
      const length = Math.hypot(dx, dy) || 1;

      p.moveX = dx / length * 4;
      p.moveY = dy / length * 4;

      if (!dx && !dy) {
        p.moveX = 0;
        p.moveY = 0;
      }

      p.x = Math.max(30, Math.min(930, p.x + p.moveX));
      p.y = Math.max(30, Math.min(510, p.y + p.moveY));

      if (p.shootCooldown > 0) p.shootCooldown--;

      // ŞUT
      if (
        p.shoot &&
        p.shootCooldown <= 0 &&
        Math.hypot(p.x - this.ball.x, p.y - this.ball.y) < 52
      ) {
        const angle = Math.atan2(
          this.ball.y - p.y,
          this.ball.x - p.x
        );

        this.ball.vx = Math.cos(angle) * 11;
        this.ball.vy = Math.sin(angle) * 11;

        this.lastTouch = p.id;
        p.shootCooldown = 8;
      }
    }

    // OYUNCU-OYUNCU ÇARPIŞMASI
    for (let i = 0; i < players.length; i++) {
      for (let j = i + 1; j < players.length; j++) {
        const a = players[i];
        const b = players[j];

        let dx = b.x - a.x;
        let dy = b.y - a.y;
        let distance = Math.hypot(dx, dy);

        if (distance < 38) {
          if (distance === 0) {
            dx = 1;
            distance = 1;
          }

          const overlap = (38 - distance) / 2;
          const nx = dx / distance;
          const ny = dy / distance;

          a.x -= nx * overlap;
          a.y -= ny * overlap;
          b.x += nx * overlap;
          b.y += ny * overlap;
        }
      }
    }

    // TOP HAREKETİ
    this.ball.x += this.ball.vx;
    this.ball.y += this.ball.vy;

    // TOP-OYUNCU ÇARPIŞMASI
    for (const p of players) {
      let dx = this.ball.x - p.x;
      let dy = this.ball.y - p.y;
      let distance = Math.hypot(dx, dy);

      if (distance < 30) {
        if (distance === 0) {
          dx = 1;
          dy = 0;
          distance = 1;
        }

        const nx = dx / distance;
        const ny = dy / distance;

        this.ball.x = p.x + nx * 30;
        this.ball.y = p.y + ny * 30;

        const approach = this.ball.vx * nx + this.ball.vy * ny;
        const playerPush = p.moveX * nx + p.moveY * ny;

        if (approach < 0) {
          this.ball.vx -= 2 * approach * nx;
          this.ball.vy -= 2 * approach * ny;
        }

        if (playerPush > 0.1) {
          this.ball.vx += p.moveX * 0.9;
          this.ball.vy += p.moveY * 0.9;
        }

        if (approach < 0 || playerPush > 0.1) {
          this.lastTouch = p.id;
        }
      }
    }

    this.ball.vx *= 0.985;
    this.ball.vy *= 0.985;

    // GOL KONTROLÜ
    if (
      this.ball.y >= 215 &&
      this.ball.y <= 325 &&
      this.ball.x <= 10
    ) {
      this.score("blue");
    } else if (
      this.ball.y >= 215 &&
      this.ball.y <= 325 &&
      this.ball.x >= 950
    ) {
      this.score("red");
    } else {
      if (this.ball.x < 21) {
        this.ball.x = 21;
        this.ball.vx = Math.abs(this.ball.vx) * 0.8;
      }

      if (this.ball.x > 939) {
        this.ball.x = 939;
        this.ball.vx = -Math.abs(this.ball.vx) * 0.8;
      }
    }

    if (this.ball.y < 21) {
      this.ball.y = 21;
      this.ball.vy = Math.abs(this.ball.vy) * 0.8;
    }

    if (this.ball.y > 519) {
      this.ball.y = 519;
      this.ball.vy = -Math.abs(this.ball.vy) * 0.8;
    }

    if (this.goalTimer > 0) this.goalTimer--;

    this.broadcast();
  }

  score(team) {
    if (team === "red") this.redScore++;
    else this.blueScore++;

    const scorer = this.players[this.lastTouch];

    if (scorer) {
      const ownGoal = scorer.team !== team;

      this.goalMessage =
        scorer.name +
        (ownGoal ? " KENDİ KALESİNE GOL!" : " GOL!");
    } else {
      this.goalMessage = team === "red"
        ? "KIRMIZI TAKIM GOL!"
        : "MAVİ TAKIM GOL!";
    }

    this.goalTimer = 90;
    this.lastTouch = null;
    this.ball = { x: 480, y: 270, vx: 0, vy: 0 };
  }

  broadcast() {
    const message = JSON.stringify({
      type: "state",
      players: Object.values(this.players),
      playerCount: this.clients.size,
      ball: this.ball,
      redScore: this.redScore,
      blueScore: this.blueScore,
      goalMessage: this.goalTimer > 0 ? this.goalMessage : ""
    });

    for (const [id, socket] of this.clients) {
      try {
        socket.send(message);
      } catch {
        this.clients.delete(id);
        delete this.players[id];
      }
    }
  }
}
