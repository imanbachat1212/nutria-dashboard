import { asyncHandler } from "../../lib/asyncHandler.js";
import * as messagesService from "./messages.service.js";

export const logMessage = asyncHandler(async (req, res) => {
  const data = await messagesService.logMessage(req.validated.body);
  res.status(201).json({ data });
});

export const listConversations = asyncHandler(async (_req, res) => {
  res.json({ data: await messagesService.listConversations() });
});

export const getThread = asyncHandler(async (req, res) => {
  const data = await messagesService.getThread(req.validated.params.clientId, req.validated.query);
  res.json({ data });
});

export const getStatus = asyncHandler(async (_req, res) => {
  res.json({ data: await messagesService.getStatus() });
});

export const send = asyncHandler(async (req, res) => {
  const data = await messagesService.sendMessage(
    { clientId: req.validated.body.client, body: req.validated.body.body },
    req.user,
  );
  res.status(201).json({ data });
});

export const markRead = asyncHandler(async (req, res) => {
  res.json({ data: await messagesService.markRead(req.validated.params.clientId) });
});

export const resolveAttention = asyncHandler(async (req, res) => {
  res.json({
    data: await messagesService.resolveAttention(req.validated.params.messageId, req.user),
  });
});

export const listQuickReplies = asyncHandler(async (_req, res) => {
  res.json({ data: await messagesService.listQuickReplies() });
});

export const createQuickReply = asyncHandler(async (req, res) => {
  res.status(201).json({ data: await messagesService.createQuickReply(req.validated.body) });
});

export const updateQuickReply = asyncHandler(async (req, res) => {
  res.json({
    data: await messagesService.updateQuickReply(req.validated.params.id, req.validated.body),
  });
});

export const deleteQuickReply = asyncHandler(async (req, res) => {
  res.json({ data: await messagesService.deleteQuickReply(req.validated.params.id) });
});
