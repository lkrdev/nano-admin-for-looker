import { LookerBackendSDK } from './looker_logging_sdk';

const MEMOIZED_READ_ONLY_METHODS = new Set<string>([
  'user',
  'all_roles',
  'role_groups',
  'all_groups',
  'search_groups_with_hierarchy',
  'all_user_attributes',
  'all_user_attribute_group_values',
  'all_folders',
  'user_roles',
  'search_users',
  'search_users_names',
  'content_metadata',
  'all_content_metadatas',
  'all_content_metadata_accesses'
]);

function buildCacheKey(methodName: string, args: any[]): string | null {
  try {
    return `${methodName}:${JSON.stringify(args)}`;
  } catch {
    return null;
  }
}

/**
 * Wraps a Looker SDK instance in a request-bound Proxy that memoizes in-flight
 * and resolved promises for select read-only, idempotent API methods.
 * The cache lives only for the lifetime of a single request.
 */
export function wrapLookerSDKWithRequestCache(sdk: LookerBackendSDK | any): LookerBackendSDK | any {
  if (!sdk || typeof sdk !== 'object') {
    return sdk;
  }

  const cache = new Map<string, Promise<any>>();

  return new Proxy(sdk, {
    get(target, prop, receiver) {
      const orig = Reflect.get(target, prop, receiver);
      const propName = String(prop);

      if (typeof orig !== 'function' || !MEMOIZED_READ_ONLY_METHODS.has(propName)) {
        return orig;
      }

      return function (...args: any[]) {
        const key = buildCacheKey(propName, args);
        if (!key) {
          return orig.apply(target, args);
        }

        const cached = cache.get(key);
        if (cached) {
          return cached;
        }

        const resultPromise = Promise.resolve(orig.apply(target, args)).catch((err) => {
          cache.delete(key);
          throw err;
        });

        cache.set(key, resultPromise);
        return resultPromise;
      };
    }
  });
}
