/** Snapping on or off, remembered on this device; on until someone turns it off. */
export const snappingSetting = (key: 'geohub_studio_snapping' | 'geohub_field_snapping') => ({
  read: () => localStorage.getItem(key) !== 'off',
  write: (on: boolean) => localStorage.setItem(key, on ? 'on' : 'off')
})
