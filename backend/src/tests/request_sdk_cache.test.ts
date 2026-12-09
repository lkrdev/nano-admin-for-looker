import test from 'node:test';
import assert from 'node:assert/strict';
import { wrapLookerSDKWithRequestCache } from '../request_sdk_cache';

test('wrapLookerSDKWithRequestCache memoizes read-only calls and skips mutations', async () => {
  let allRolesCalls = 0;
  let userCalls = 0;
  let updateUserCalls = 0;

  const rawSdk = {
    ok: async (p: any) => await p,
    all_roles: async () => {
      allRolesCalls++;
      return [{ id: '1', name: 'Viewer' }];
    },
    user: async (id: string, fields?: string) => {
      userCalls++;
      return { id, fields };
    },
    update_user: async (id: string, body: any) => {
      updateUserCalls++;
      return { id, ...body };
    }
  };

  const cachedSdk = wrapLookerSDKWithRequestCache(rawSdk);

  const [r1, r2] = await Promise.all([
    cachedSdk.ok(cachedSdk.all_roles({ fields: 'id,name' })),
    cachedSdk.ok(cachedSdk.all_roles({ fields: 'id,name' }))
  ]);
  assert.deepEqual(r1, r2);
  assert.equal(allRolesCalls, 1);

  await cachedSdk.ok(cachedSdk.user('100', 'id,group_ids'));
  await cachedSdk.ok(cachedSdk.user('100', 'id,group_ids'));
  await cachedSdk.ok(cachedSdk.user('100', 'id,role_ids'));
  assert.equal(userCalls, 2);

  await cachedSdk.ok(cachedSdk.update_user('100', { first_name: 'A' }));
  await cachedSdk.ok(cachedSdk.update_user('100', { first_name: 'A' }));
  assert.equal(updateUserCalls, 2);
});
