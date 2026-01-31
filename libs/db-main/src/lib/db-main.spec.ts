import { dbMain } from './db-main';

describe('dbMain', () => {
  it('should work', () => {
    expect(dbMain()).toEqual('db-main');
  });
});
