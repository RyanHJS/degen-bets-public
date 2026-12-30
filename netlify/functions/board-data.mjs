import {getStore} from '@netlify/blobs';
import board from '../../board/data/games.json' with {type: 'json'};
import seed from '../../board/data/history.json' with {type: 'json'};
import {createApi, fetchUpstream} from '../public-api.mjs';

export const config = {path: ['/api/history', '/api/injuries', '/api/sportsbook']};

export default function handler(request) {
  const store = getStore({name: 'board-data-v1', consistency: 'strong'});
  return createApi({
    board, seed, fetchUpstream,
    read: key => store.get(key, {type: 'json'}),
    write: (key, value) => store.setJSON(key, value),
    add: (key, value) => store.setJSON(key, value, {onlyIfNew: true}),
    list: async prefix => (await store.list({prefix})).blobs.map(item => item.key),
  })(request);
}
