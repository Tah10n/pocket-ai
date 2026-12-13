import { useCallback } from 'react';
import { Alert } from 'react-native';
import { useDownloadStore } from '../store/downloadStore';
import { getModelDownloadManager } from '../services/ModelDownloadManager';
import { notificationService } from '../services/NotificationService';
import { isPrivateStorageWritable } from '../services/storage';
import { selectModelProjectorLifecycleState } from '../store/modelsStore';
import { ModelMetadata } from '../types/models';
import type { ModelDownloadRequestOptions } from '../types/downloads';
import { useShallow } from 'zustand/react/shallow';
import i18n from '../i18n';

let hasShownNotificationsWarning = false;

function isPrivateStorageReadyForDownload(): boolean {
  return isPrivateStorageWritable();
}

function ensurePrivateStorageReadyForDownload(): boolean {
  if (isPrivateStorageReadyForDownload()) {
    return true;
  }

  Alert.alert(i18n.t('storageRecovery.title'), i18n.t('storageRecovery.privateUnavailableMessage'));
  return false;
}

export function useModelDownload() {
  const queueIds = useDownloadStore(useShallow((state) => state.queue.map((model) => model.id)));
  const activeDownloadId = useDownloadStore((state) => state.activeDownloadId);
  const addToQueue = useDownloadStore((state) => state.addToQueue);

  const startDownload = useCallback((
    model: ModelMetadata,
    downloadOptions?: ModelDownloadRequestOptions,
    canQueue?: () => boolean,
  ) => {
    void (async () => {
      let didQueueDownload = false;
      const queueDownload = () => {
        if (didQueueDownload) {
          return true;
        }

        if (!ensurePrivateStorageReadyForDownload() || (canQueue && !canQueue())) {
          return false;
        }

        didQueueDownload = true;
        addToQueue(model, downloadOptions);
        return true;
      };

      try {
        if (!ensurePrivateStorageReadyForDownload()) {
          return;
        }

        const userNotificationsEnabled = await notificationService.areUserNotificationsEnabled();
        if (userNotificationsEnabled || hasShownNotificationsWarning) {
          queueDownload();
          return;
        }

        if (!queueDownload()) {
          return;
        }
        hasShownNotificationsWarning = true;
        Alert.alert(
          i18n.t('notifications.permissions.title'),
          i18n.t('notifications.permissions.body'),
          [
            {
              text: i18n.t('notifications.permissions.enable'),
              onPress: () => {
                void notificationService.requestPermissions()
                  .catch((error) => {
                    console.warn('[useModelDownload] Failed to request notification permission', error);
                  })
                  .finally(queueDownload);
              },
            },
            {
              text: i18n.t('notifications.permissions.openSettings'),
              onPress: () => {
                void notificationService.openSystemSettings()
                  .catch((error) => {
                    console.warn('[useModelDownload] Failed to open system settings', error);
                  })
                  .finally(queueDownload);
              },
            },
            {
              text: i18n.t('notifications.permissions.continue'),
              style: 'cancel',
              onPress: queueDownload,
            },
          ],
          {
            cancelable: true,
            onDismiss: queueDownload,
          },
        );
      } catch (error) {
        console.warn('[useModelDownload] Failed to check notification capability', error);
        queueDownload();
      }
    })();
  }, [addToQueue]);

  const pauseDownload = useCallback((modelId: string) => {
    void getModelDownloadManager().pauseDownload(modelId).catch((error) => {
      console.warn(`[useModelDownload] Failed to pause download for ${modelId}`, error);
    });
  }, []);

  const cancelDownload = useCallback((modelId: string) => {
    void getModelDownloadManager().cancelDownload(modelId).catch((error) => {
      console.warn(`[useModelDownload] Failed to cancel download for ${modelId}`, error);
    });
  }, []);

  const getModelFromQueue = useCallback((modelId: string) => {
    return useDownloadStore.getState().queue.find((model) => model.id === modelId);
  }, []);

  const getProjectorLifecycleState = useCallback((model: ModelMetadata) => {
    return selectModelProjectorLifecycleState(model);
  }, []);

  return {
    queueIds,
    activeDownloadId,
    startDownload,
    pauseDownload,
    cancelDownload,
    getModelFromQueue,
    getProjectorLifecycleState,
  };
}
