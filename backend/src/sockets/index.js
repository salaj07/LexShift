
// ─── src/sockets/index.js ────────────────────────────────────────────────────
//
// PURPOSE:
//   This file sets up the Socket.io WebSocket server.
//   It also subscribes to a Redis channel so it can receive status updates
//   that the worker process (a separate Node.js process) publishes.
//
//  REDIS PUB/SUB
//   The worker (worker.js) and the server (server.js) are TWO separate processes.
//   Socket.io lives on the server — the worker can't call io.emit() directly.
//   So the worker PUBLISHES status events to a Redis channel,
//   and the server SUBSCRIBES to that channel and relays them via socket.io.
//
//   Flow:  Worker → redis.publish() → Redis → subscriber here → io.to(userId).emit()
// ─────────────────────────────────────────────────────────────────────────────

const { Server } = require('socket.io');
const Redis = require('ioredis');
const cookieParser = require('cookie-parser');
const jwt = require('jsonwebtoken');
const logger = require('../utils/logger');

// We'll store the io instance so it can be imported by other files if needed
let io;

// ─── REDIS SUBSCRIBER ────────────────────────────────────────────────────────
// A dedicated Redis connection just for subscribing to the "lexshift:progress" channel.
// NOTE: A subscriber connection CANNOT be used for other Redis commands.
const createRedisSubscriber = () => {
  const subscriber = new Redis({
    host: process.env.REDIS_HOST,
    port: Number(process.env.REDIS_PORT),
    password: process.env.REDIS_PASSWORD,
  });

  subscriber.on('error', (err) => {
    logger.error(`Redis subscriber error: ${err.message}`);
  });

  return subscriber;
};

// ─── INITIALIZE SOCKETS ──────────────────────────────────────────────────────
// Called from server.js — receives the HTTP server instance and attaches socket.io to it.
const initializeSockets = (httpServer) => {
  // Create socket.io server, allow connections from the frontend dev server
  const clientUrl = process.env.CLIENT_URL || 'http://localhost:5173';
  io = new Server(httpServer, {
    cors: {
      // Must use exact origin (not *) when credentials:true
      // because browsers block wildcard origin with credentialed requests
      origin: clientUrl,
      credentials: true,
    },
    // CORS does not cover WebSocket, and in production the login cookie is sent
    // cross-site (sameSite 'none'), so refuse handshakes from other web origins.
    // Non-browser clients send no Origin and still need a valid token.
    allowRequest: (req, callback) => {
      callback(null, !req.headers.origin || req.headers.origin === clientUrl);
    },
  });

  // ── Authentication ────────────────────────────────────────────────────────
  // Same httpOnly `token` cookie as the REST API. Engine middleware runs on
  // polling requests and on the WebSocket upgrade request.
  io.engine.use(cookieParser());
  io.use((socket, next) => {
    try {
      const { id, exp } = jwt.verify(socket.request.cookies.token, process.env.JWT_SECRET);
      if (!id) throw new Error('token has no user id');
      socket.data.userId = String(id);
      socket.data.expiresAt = exp * 1000;
      next();
    } catch (error) {
      logger.warn(`Socket auth failed: ${error.message}`);
      next(new Error('Unauthorized'));
    }
  });

  // ── Client Connection Handler ─────────────────────────────────────────────
  io.on('connection', (socket) => {
    logger.info(`Socket connected: ${socket.id}`);

    // Each user gets a private room named after their verified user ID, so
    // updates reach ONLY that user. Clients cannot choose which room they join.
    socket.join(socket.data.userId);
    logger.info(`User ${socket.data.userId} joined private room`);

    // The token is only checked on connect, so end the socket when it expires
    const expiry = setTimeout(() => socket.disconnect(true), socket.data.expiresAt - Date.now());

    // Log when user disconnects
    socket.on('disconnect', () => {
      clearTimeout(expiry);
      logger.info(`Socket disconnected: ${socket.id}`);
    });
  });

  // ── Redis Subscriber Setup ────────────────────────────────────────────────
  const subscriber = createRedisSubscriber();

  // Subscribe to the channel the worker publishes to
  subscriber.subscribe('lexshift:progress', (err) => {
    if (err) {
      logger.error(`Failed to subscribe to Redis channel: ${err.message}`);
    } else {
      logger.info('Subscribed to Redis channel: lexshift:progress');
    }
  });

  // When the worker publishes a status update, this fires
  subscriber.on('message', (channel, message) => {
    try {
      // Worker sends: { docId, userId, status }
      const { docId, userId, status } = JSON.parse(message);

      // Emit the update ONLY to the specific user's room
      io.to(userId).emit('progressUpdate', { docId, status });

      logger.info(`progressUpdate emitted → userId: ${userId} | status: ${status}`);
    } catch (err) { 
      logger.error(`Error parsing progress message: ${err.message}`);
    }
  });

  logger.info('WebSocket server initialized');
  return io;
};

// Export both the init function and the io instance
// io can be imported elsewhere if needed (not required for now)
module.exports = { initializeSockets, getIO: () => io };
