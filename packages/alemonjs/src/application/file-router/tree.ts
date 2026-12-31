import type { FileTreeNode, StoreResponseItem } from '../../types/index.js';

export function createTreeNode(): FileTreeNode {
  return { files: [], children: new Map() };
}

/**
 * 将扁平的 response 数组 + middlewareResponse 字典按 stateKey 层级组装为树
 */
export function buildFileTree(files: StoreResponseItem[], middlewareResponse: { [key: string]: StoreResponseItem } | undefined): FileTreeNode {
  const root = createTreeNode();

  for (const file of files) {
    if (!file.stateKey) {
      root.files.push(file);
      continue;
    }
    const parts = file.stateKey.split(':');
    let node = root;

    for (const part of parts) {
      if (!node.children.has(part)) {
        node.children.set(part, createTreeNode());
      }
      node = node.children.get(part)!;
    }
    node.files.push(file);
  }

  if (middlewareResponse) {
    for (const [key, mw] of Object.entries(middlewareResponse)) {
      const parts = key.split(':');
      let node = root;

      for (const part of parts) {
        if (!node.children.has(part)) {
          node.children.set(part, createTreeNode());
        }
        node = node.children.get(part)!;
      }
      node.middleware = mw;
    }
  }

  return root;
}

/**
 * 合并两棵文件树
 */
export function mergeFileTree(target: FileTreeNode, source: FileTreeNode) {
  target.files.push(...source.files);

  if (source.middleware) {
    if (!target.middleware) {
      target.middleware = source.middleware;
    } else {
      console.warn(`[mergeFileTree] middleware conflict at same stateKey, keeping first (${target.middleware.path}), discarding (${source.middleware.path})`);
    }
  }

  for (const [key, child] of source.children) {
    if (target.children.has(key)) {
      mergeFileTree(target.children.get(key), child);
    } else {
      target.children.set(key, child);
    }
  }
}
