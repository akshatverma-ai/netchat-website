import { handleNotifyRequest } from './notify.js';

export default async function handler(req, res) {
  return handleNotifyRequest(req, res, 'message');
}
