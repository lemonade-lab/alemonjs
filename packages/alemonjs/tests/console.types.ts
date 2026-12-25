import { defineChildren, type ConsoleVariable, type WorkflowAction, type ReplyBlock } from 'alemonjs';

const realm: ConsoleVariable = {
  title: '境界',
  example: '元婴初期',
  async resolve(event, signal) {
    signal.throwIfAborted();
    return event.UserId;
  }
};

const greet: WorkflowAction = {
  title: '问候',
  example: '你好，小柠檬',
  run(input, context, signal) {
    signal.throwIfAborted();
    return input + context.userName;
  }
};

const profile: WorkflowAction = {
  title: '会员信息',
  example: { score: 1280, level: '黄金会员' },
  async run(_input, context) {
    return { user: context.userId, score: 1280, level: '黄金会员' };
  }
};

export default defineChildren({
  register() {
    return { consoleVariables: { realm }, consoleActions: { greet, profile } };
  }
});

export const block: ReplyBlock = { type: 'text', text: '{{plugin:garden:realm}}' };
