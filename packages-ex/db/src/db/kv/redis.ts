import { updatesFor } from './queue.js';
import { getStoreRedis, RedisStoreError } from '../redis.js';
import { redisExecutor } from '../redis-store.js';
import { KVStoreError, type Backend } from './backend.js';

// Check the condition, change the payload and apply expiry in one Redis command.
// Prefix opaque JSON with a fixed-width UUID. Redis scripts don't roll back
// previous commands on error, so commit payload, version and expiry in one SET.
const mutateScript = `
local k=KEYS[1]
local op, data, version, ttl, keep, condition, expected=unpack(ARGV)
local old=redis.call('GET',k)
if old and (string.len(old)<38 or string.sub(old,37,37)~=':') then return 'invalid' end
if condition=='nx' and old or condition=='xx' and not old then return 'conflict' end
if condition=='match' and (not old or string.sub(old,1,36)~=expected) then return 'conflict' end
if op=='expire' then data=string.sub(old,38) end
if op=='increment' then
  local value=old and string.sub(old,38) or '0'
  if not string.match(value,'^%-?%d+$') then return 'counter' end
  local n=tonumber(value)
  if math.abs(n)>9007199254740991 then return 'counter' end
  n=n+tonumber(data)
  if math.abs(n)>9007199254740991 then return 'counter' end
  data=string.format('%.0f',n)
end
local entry=version..':'..data
if old and keep=='1' then redis.call('SET',k,entry,'KEEPTTL')
elseif ttl=='0' then redis.call('SET',k,entry)
else redis.call('SET',k,entry,'EX',ttl) end
if op=='increment' then return data end
return 'ok'`;

function written(result: unknown) {
  if (result === 'conflict') return false;
  if (result === 'ok') return true;
  if (result === 'invalid') throw new KVStoreError('INVALID_DATA');
  throw new RedisStoreError('WRITE_UNCERTAIN');
}

export function redisBackend(instance?: string): Backend {
  const client = getStoreRedis(instance);
  const execute = redisExecutor(client, instance);
  return {
    schedule: updatesFor(client),
    async read(key) {
      const entry = await execute(false, r => r.get(key));
      if (entry === null) return null;
      if (typeof entry !== 'string' || entry === 'QUEUED') throw new RedisStoreError('INVALID_RESPONSE');
      if (entry.length < 38 || entry[36] !== ':') throw new KVStoreError('INVALID_DATA');
      return { data: entry.slice(37), version: entry.slice(0, 36) };
    },
    async ttl(key) {
      const ms = await execute(false, r => r.pttl(key));
      if (!Number.isSafeInteger(ms) || ms < -2) throw new RedisStoreError('INVALID_RESPONSE');
      return ms < 0 ? ms : Math.max(1, Math.ceil(ms / 1000));
    },
    async remove(key) {
      const count = await execute(true, r => r.del(key));
      if (count !== 0 && count !== 1) throw new RedisStoreError('WRITE_UNCERTAIN');
      return count === 1;
    },
    async expire(key, seconds, version) {
      return written(await execute(true, r => r.eval(mutateScript, 1, key, 'expire', '', version, seconds, '0', 'xx', '')));
    },
    async mutate(key, request) {
      const { op, data, version, ttl, keepTTL, condition, expected } = request;
      const result = await execute(true, r => r.eval(mutateScript, 1, key, op, data, version, ttl, keepTTL ? '1' : '0', condition, expected ?? ''));
      if (op === 'set') return written(result);
      if (result === 'counter') throw new KVStoreError('INVALID_COUNTER');
      if (op === 'increment' && typeof result === 'string' && /^-?\d+$/.test(result) && Number.isSafeInteger(Number(result))) return Number(result);
      if (result === 'invalid') throw new KVStoreError('INVALID_DATA');
      throw new RedisStoreError('WRITE_UNCERTAIN');
    }
  };
}
