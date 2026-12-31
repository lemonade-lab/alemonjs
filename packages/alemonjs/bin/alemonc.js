#!/usr/bin/env node
import { updateConfig } from './updateConfig.js';
import { run } from './run.js';
import { start } from './start.js';
import { versionUpdate } from './versionUpdate.js';
import { info } from './info.js';
import { platformAdd, platformRemove, platformList } from './platform.js';
import { login } from './login.js';
import { publish } from './publish.js';
import { branch } from './branch.js';
import { inspectConfig } from './config.js';
import { Command } from 'commander';
import { createRequire } from 'node:module';
const { version } = createRequire(import.meta.url)('../package.json');
const program = new Command();

program.name('alemonc').description('CLI to some alemonc actions and scripts').version(version);

const config = program.command('config').description('检查消息访问配置');
const configPath = process.env.CFG_PATH || 'alemon.config.yaml';
config.command('check').option('--file <path>', '配置文件路径', configPath).action(inspectConfig);
config
  .command('explain')
  .option('--file <path>', '配置文件路径', configPath)
  .requiredOption('--platform <name>', '平台名')
  .option('--bot-id <id>', '机器人 ID')
  .option('--channel-id <id>', '子频道目标 ID')
  .option('--private', '私聊')
  .option('--app <name>', '仅查询此模块')
  .option('--mentioned', '消息已 @ 机器人')
  .option('--interaction', '按钮交互事件')
  .action(inspectConfig);

program
  .command('add <key> [values...]')
  .description('给key为数据的值添加元素')
  .action((key, values) => updateConfig('add', key, values));

program
  .command('remove <key> [values...]')
  .description('给key为数据的值移除元素')
  .action((key, values) => updateConfig('remove', key, values));

program
  .command('set <key> [values...]')
  .description('给某个key设置值')
  .action((key, values) => updateConfig('set', key, values));

program
  .command('del <key>')
  .description('删除指定配置')
  .action(key => updateConfig('del', key));

program
  .command('get <key>')
  .description('获取指定配置')
  .action(key => updateConfig('get', key));

program
  .command('run [script]')
  .description('运行指定脚本')
  .action(script => {
    run(script);
  });

program
  .command('start')
  .description('启动 package.json 中的 main 入口')
  .option('--safe', '仅在本机启动修复控制台')
  .option('--guard', '启用独立心跳守护与安全启动保护')
  .action(async options => {
    if (options.guard) {
      const { supervise } = await import('./guard.js');
      return supervise({ safe: !!options.safe });
    }
    if (options.safe) {
      process.env.ALEMON_SAFE_MODE = '1';
      await import('../lib/index.js');
      return (await import('../lib/application/runtime/safe-server.js')).startSafe();
    }
    start();
  });

program
  .command('version update')
  .description('检查并更新 alemonjs 和 @alemonjs/* 包到最新版本')
  .action(() => {
    versionUpdate();
  });

program
  .command('update')
  .description('检查并更新 alemonjs 和 @alemonjs/* 包到最新版本')
  .action(() => {
    versionUpdate();
  });

program
  .command('upgrade')
  .description('检查并更新 alemonjs 和 @alemonjs/* 包到最新版本')
  .action(() => {
    versionUpdate();
  });

program
  .command('branch <name>')
  .description('创建并切换到 dev-YYYYMMDD-<name> 分支，日期使用当天本地日期')
  .action(name => {
    try {
      branch(name);
    } catch (error) {
      console.error(error instanceof Error ? error.message : error);
      process.exit(1);
    }
  });

program
  .command('publish [release]')
  .option('--source-branch <branch>', '显式指定 CI 源码分支，HEAD 必须与 origin 上的该分支一致')
  .option('--no-tag', '只更新产物分支，不创建或推送标签')
  .option('--ci', '校验远端源码分支并禁用 Git 交互，GitHub Actions 自动启用')
  .description('隔离构建当前 commit，目标分支符合 release 或 *-release 规则时打标签；支持版本号及 patch/minor/major/prepatch/preminor/premajor/prerelease')
  .option('--branch <branch>', '覆盖产物目标分支，默认主分支为 release，其他为源码分支名（/ 替换为 -）加 -release；目标符合 release 或 *-release 规则时打标签')
  .option('--preid <preid>', '预发布标识，如 alpha/beta/rc/next', 'beta')
  .option('--dry-run', '只执行检查和打包，不真正发布')
  .option('--skip-build', '跳过构建')
  .option('--no-git-checks', '兼容旧参数；隔离构建不检查或修改原工作区')
  .action(async (release, options) => {
    try {
      if (options.ci || options.sourceBranch !== undefined || process.env.GITHUB_ACTIONS === 'true') process.env.GIT_TERMINAL_PROMPT = '0';
      await publish(release, options);
    } catch (error) {
      console.error(error instanceof Error ? error.message : error);
      process.exit(1);
    }
  });

program
  .command('info')
  .description('输出项目诊断信息')
  .action(() => {
    info();
  });

const platformCmd = program.command('platform').description('平台管理');

platformCmd
  .command('add <name>')
  .description('安装并注册平台 (如 discord, kook, qq-bot)')
  .action(name => {
    platformAdd(name);
  });

platformCmd
  .command('remove <name>')
  .description('卸载并移除平台')
  .action(name => {
    platformRemove(name);
  });

platformCmd
  .command('list')
  .description('列出已安装的平台')
  .action(() => {
    platformList();
  });

program
  .command('login <platform>')
  .description('引导式配置平台 token (discord, kook, qq-bot, onebot, telegram)')
  .action(platform => {
    login(platform);
  });

program
  .command('help')
  .description('获取帮助')
  .action(() => {
    program.help();
  });

program.parseAsync(process.argv);
