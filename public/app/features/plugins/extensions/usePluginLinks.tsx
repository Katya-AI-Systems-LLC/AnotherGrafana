import { isString } from 'lodash';
import { useEffect, useMemo, useState } from 'react';
import { useObservable } from 'react-use';

import { PluginExtensionLink, PluginExtensionTypes, usePluginContext } from '@grafana/data';
import { UsePluginLinksOptions, UsePluginLinksResult } from '@grafana/runtime';

import { useAddedLinksRegistry } from './ExtensionRegistriesContext';
import { useLoadAppPlugins } from './useLoadAppPlugins';
import {
  generateExtensionId,
  getExtensionPointPluginDependencies,
  getLinkExtensionOnClick,
  getLinkExtensionOverrides,
  getLinkExtensionPathWithTracking,
  getReadOnlyProxy,
} from './utils';
import { validateExtensionPoint } from './validateExtensionPoint';
import { isPromise } from './validators';

// Returns an array of component extensions for the given extension point
export function usePluginLinks({
  limitPerPlugin,
  extensionPointId,
  context,
}: UsePluginLinksOptions): UsePluginLinksResult {
  const registry = useAddedLinksRegistry();
  const pluginContext = usePluginContext();
  const registryState = useObservable(registry.asObservable());
  const { isLoading: isLoadingAppPlugins } = useLoadAppPlugins(getExtensionPointPluginDependencies(extensionPointId));
  const [asyncOverrides, setAsyncOverrides] = useState<
    Record<string, Awaited<ReturnType<typeof getLinkExtensionOverrides>>>
  >({});
  const [isLoadingAsync, setIsLoadingAsync] = useState(false);

  const { result, pointLog } = useMemo(() => {
    return validateExtensionPoint({
      extensionPointId,
      pluginContext,
      isLoadingAppPlugins,
    });
  }, [extensionPointId, pluginContext, isLoadingAppPlugins]);

  const frozenContext = useMemo(() => (context ? getReadOnlyProxy(context) : {}), [context]);

  // Extract added links once
  const addedLinks = useMemo(() => registryState?.[extensionPointId] ?? [], [registryState, extensionPointId]);

  // Handle async configure functions
  useEffect(() => {
    if (result) {
      return;
    }

    const asyncConfigs: Array<{
      id: string;
      promise: Promise<Awaited<ReturnType<typeof getLinkExtensionOverrides>>>;
    }> = [];

    for (const addedLink of addedLinks) {
      const { pluginId } = addedLink;
      const linkLog = pointLog.child({
        path: addedLink.path ?? '',
        title: addedLink.title,
        description: addedLink.description ?? '',
        onClick: typeof addedLink.onClick,
      });

      if (addedLink.configure) {
        const overrides = getLinkExtensionOverrides(pluginId, addedLink, linkLog, frozenContext);
        if (isPromise(overrides)) {
          const id = generateExtensionId(pluginId, extensionPointId, addedLink.title);
          asyncConfigs.push({
            id,
            promise: getLinkExtensionOverrides(pluginId, addedLink, linkLog, frozenContext),
          });
        }
      }
    }

    if (asyncConfigs.length > 0) {
      setIsLoadingAsync(true);
      Promise.all(
        asyncConfigs.map(async ({ id, promise }) => {
          try {
            const overrides = await promise;
            return { id, overrides };
          } catch (error) {
            return { id, overrides: undefined };
          }
        })
      ).then((results) => {
        const overridesMap: Record<string, Awaited<ReturnType<typeof getLinkExtensionOverrides>>> = {};
        for (const { id, overrides } of results) {
          overridesMap[id] = overrides;
        }
        setAsyncOverrides(overridesMap);
        setIsLoadingAsync(false);
      });
    } else {
      setIsLoadingAsync(false);
      setAsyncOverrides({});
    }
  }, [addedLinks, extensionPointId, frozenContext, pointLog, result]);

  return useMemo(() => {
    if (result) {
      return {
        isLoading: result.isLoading || isLoadingAsync,
        links: [],
      };
    }

    const extensions: PluginExtensionLink[] = [];
    const extensionsByPlugin: Record<string, number> = {};

    for (const addedLink of addedLinks) {
      const { pluginId } = addedLink;
      const linkLog = pointLog.child({
        path: addedLink.path ?? '',
        title: addedLink.title,
        description: addedLink.description ?? '',
        onClick: typeof addedLink.onClick,
      });

      // Only limit if the `limitPerPlugin` is set
      if (limitPerPlugin && extensionsByPlugin[pluginId] >= limitPerPlugin) {
        linkLog.debug(`Skipping link extension from plugin "${pluginId}". Reason: Limit reached.`);
        continue;
      }

      if (extensionsByPlugin[pluginId] === undefined) {
        extensionsByPlugin[pluginId] = 0;
      }

      const extensionId = generateExtensionId(pluginId, extensionPointId, addedLink.title);
      const syncOverrides = getLinkExtensionOverrides(pluginId, addedLink, linkLog, frozenContext);

      // If it's a promise, use the async overrides from state
      const overrides = isPromise(syncOverrides) ? asyncOverrides[extensionId] : syncOverrides;

      // configure() returned an `undefined` -> hide the extension
      if (addedLink.configure && overrides === undefined) {
        continue;
      }

      const path = overrides?.path || addedLink.path;
      const extension: PluginExtensionLink = {
        id: extensionId,
        type: PluginExtensionTypes.link,
        pluginId: pluginId,
        onClick: getLinkExtensionOnClick(pluginId, extensionPointId, addedLink, linkLog, frozenContext),

        // Configurable properties
        icon: overrides?.icon || addedLink.icon,
        title: overrides?.title || addedLink.title,
        description: overrides?.description || addedLink.description || '',
        path: isString(path) ? getLinkExtensionPathWithTracking(pluginId, path, extensionPointId) : undefined,
        category: overrides?.category || addedLink.category,
      };

      extensions.push(extension);
      extensionsByPlugin[pluginId] += 1;
    }

    return {
      isLoading: isLoadingAsync,
      links: extensions,
    };
  }, [extensionPointId, limitPerPlugin, addedLinks, asyncOverrides, isLoadingAsync, frozenContext, pointLog, result]);
}
