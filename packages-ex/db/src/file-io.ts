import * as fs from 'node:fs';
import type { FileHandle } from 'node:fs/promises';

const { O_CREAT, O_WRONLY, O_RDWR, O_TRUNC, O_APPEND, O_EXCL } = fs.constants;
const writeFlags = {
  w: O_WRONLY | O_CREAT | O_TRUNC,
  wx: O_WRONLY | O_CREAT | O_EXCL,
  a: O_WRONLY | O_CREAT | O_APPEND,
  ax: O_WRONLY | O_CREAT | O_APPEND | O_EXCL,
  'r+': O_RDWR,
  'w+': O_RDWR | O_CREAT | O_TRUNC,
  'wx+': O_RDWR | O_CREAT | O_EXCL,
  'a+': O_RDWR | O_CREAT | O_APPEND,
  'ax+': O_RDWR | O_CREAT | O_APPEND | O_EXCL
};

type Flag = keyof typeof writeFlags;
type WriteSettings = {
  ifMatch?: string;
  ifNoneMatch?: '*';
  flag?: Flag;
  flags?: Flag;
  mode?: number;
  atomic?: boolean;
  cleanupOnError?: boolean;
  encoding?: BufferEncoding;
};
export type WriteOptions = WriteSettings & { signal?: AbortSignal };
type StreamOptions = { encoding?: BufferEncoding; start?: number; highWaterMark?: number };
export type ReadStreamOptions = StreamOptions & { end?: number };
export type WriteStreamOptions = StreamOptions & WriteSettings;

export function checkOptions(options: object, keys: string[]) {
  if (!options || typeof options !== 'object' || Array.isArray(options) || Object.keys(options).some(k => !keys.includes(k))) {
    throw new TypeError('无效的文件操作选项');
  }
}

function range({ start, end, highWaterMark }: ReadStreamOptions) {
  if (highWaterMark !== undefined && (!Number.isSafeInteger(highWaterMark) || highWaterMark < 1)) throw new RangeError('highWaterMark 必须为正整数');
  if (start !== undefined && (!Number.isSafeInteger(start) || start < 0)) throw new RangeError('无效的 start');
  if (end !== undefined && end !== Infinity && (!Number.isSafeInteger(end) || end < (start ?? 0))) throw new RangeError('无效的 end');
}

export function writePlan(options: WriteStreamOptions, stream = false) {
  checkOptions(options, [
    'ifMatch',
    'ifNoneMatch',
    'flag',
    'flags',
    'atomic',
    'cleanupOnError',
    'mode',
    'encoding',
    ...(stream ? ['start', 'highWaterMark'] : ['signal'])
  ]);
  const { flag, flags, mode = 0o600, encoding, start, highWaterMark } = options;
  if (flag !== undefined && flags !== undefined && flag !== flags) throw new TypeError('flag 和 flags 冲突');
  const key = flag === undefined ? (flags === undefined ? 'w' : flags) : flag;
  if (typeof key !== 'string' || !Object.hasOwn(writeFlags, key)) throw new TypeError('无效的文件写入标志');
  const { ifMatch, ifNoneMatch } = options;
  const conditional = 'ifMatch' in options || 'ifNoneMatch' in options;
  if ('ifMatch' in options && ('ifNoneMatch' in options || typeof ifMatch !== 'string' || !/^"[0-9a-f]{64}"$/.test(ifMatch)))
    throw new TypeError('无效的 ifMatch 或条件冲突');
  if ('ifNoneMatch' in options && ifNoneMatch !== '*') throw new TypeError('ifNoneMatch 必须是 *');
  if (conditional && (options.atomic === false || !['w', 'w+'].includes(key))) throw new TypeError('条件写入仅支持原子覆盖模式');
  const bits = writeFlags[key];
  const exclusive = !!(bits & O_EXCL) || ifNoneMatch === '*';
  const { atomic = !!(bits & O_TRUNC), cleanupOnError = exclusive } = options;
  if (typeof atomic !== 'boolean' || typeof cleanupOnError !== 'boolean') throw new TypeError('无效的写入保护选项');
  if (atomic && !exclusive && !(bits & O_TRUNC)) throw new TypeError('追加和原地更新不支持 atomic');
  if (cleanupOnError && !exclusive && !atomic) throw new TypeError('原地写入不支持失败清理');
  if (start !== undefined && bits & O_APPEND) throw new TypeError('追加模式不能指定 start');
  if (encoding !== undefined && !Buffer.isEncoding(encoding)) throw new TypeError('无效的编码');
  range({ start, highWaterMark });
  return { bits, mode, exclusive, atomic, cleanupOnError, encoding, start, highWaterMark, key, ifMatch, ifNoneMatch };
}

export type WriteSession = {
  handle: FileHandle;
  finish: (success: boolean) => Promise<void>;
};

export function readStream(path: string, options: ReadStreamOptions, open: () => Promise<FileHandle>) {
  checkOptions(options, ['start', 'end', 'highWaterMark', 'encoding']);
  const { start, end, highWaterMark, encoding } = options;
  range({ start, end, highWaterMark });
  let handle: FileHandle;
  return fs.createReadStream(path, {
    start,
    end,
    encoding,
    highWaterMark,
    fs: {
      open(_path, _flags, _mode, done) {
        void open().then(file => {
          handle = file;
          done(null, file.fd);
        }, done);
      },
      read: fs.read,
      close(_fd, done) {
        void handle.close().then(() => done(null), done);
      }
    }
  });
}

export function writeStream(path: string, plan: ReturnType<typeof writePlan>, open: () => Promise<WriteSession>) {
  let session: WriteSession;
  let completion: Promise<void>;
  const { key: flags, start, encoding, highWaterMark, mode } = plan;
  const stream = fs.createWriteStream(path, {
    flags,
    start,
    encoding,
    highWaterMark,
    mode,
    fs: {
      open(_path, _flags, _mode, done) {
        void open().then(value => {
          session = value;
          done(null, value.handle.fd);
        }, done);
      },
      write: fs.write,
      writev: fs.writev,
      close(_fd, done) {
        // destroy() can race with _final. Only one path owns closing the handle.
        completion ??= session.finish(false);
        void completion.then(() => done(null), done);
      }
    }
  });
  // A successful finish event must mean the staged file has already been published.
  stream._final = done => {
    completion ??= session.finish(!stream.destroyed);
    void completion.then(() => done(), done);
  };
  return stream;
}
