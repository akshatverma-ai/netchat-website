import { proxyMediaRequest } from './netchat-media.js';

export const config = {
  api: {
    bodyParser: false,
  },
};

export default async function handler(req, res) {
  return proxyMediaRequest(req, res, { isShortMediaAlias: true });
}
