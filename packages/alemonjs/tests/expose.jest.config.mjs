import config from '../../../jest.config.js';

export default {
  ...config,
  rootDir: '../../..',
  testMatch: ['<rootDir>/__tests__/packages/alemonjs/expose.test.ts']
};
