import type { AppSettings, NotificationSettings, PlayerIdentity } from '@shared/contracts'
import { inject, type InjectionKey } from 'vue'

/** 设置页父级持有的可编辑表单状态（identity / notifications 为可变副本）。 */
export interface SettingsForm extends Omit<AppSettings, 'identity' | 'notifications'> {
  identity: PlayerIdentity
  notifications: NotificationSettings
}

export const SETTINGS_FORM_KEY: InjectionKey<SettingsForm> = Symbol('ddnetx:settings-form')

export function useSettingsForm(): SettingsForm {
  const form = inject(SETTINGS_FORM_KEY)
  if (!form) {
    throw new Error('SettingsForm 未通过 provide 注入')
  }
  return form
}
