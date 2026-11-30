import { createSlice } from '@reduxjs/toolkit';

const initialState = {
  // Destination folder on /files/downloads. Shared by the search panel and the
  // manual download form so a destination entered in one is still there in the
  // other. Persisted to the account (User.downloadDestination) by
  // useDownloadDestinationSync, so it also survives reloads and other devices.
  destinationPath: '',
  // True once the account's saved destination has been loaded into
  // destinationPath. Nothing is saved back before that, so an empty field on
  // first render can't overwrite the stored value.
  hydrated: false,
  // Last value known to be stored on the account; a save is only sent when
  // destinationPath differs from it.
  savedPath: '',
};

const downloadsSlice = createSlice({
  name: 'downloads',
  initialState,
  reducers: {
    setDestinationPath: (state, action) => {
      state.destinationPath = action.payload;
    },

    // Load the account's saved destination. A value typed before the load
    // finished wins over it (and is then saved, since it differs from savedPath).
    hydrateDestinationPath: (state, action) => {
      const saved = action.payload ?? '';
      if (!state.destinationPath) state.destinationPath = saved;
      state.savedPath = saved;
      state.hydrated = true;
    },

    markDestinationSaved: (state, action) => {
      state.savedPath = action.payload;
    },

    resetDownloads: () => initialState,
  },
});

export const { setDestinationPath, hydrateDestinationPath, markDestinationSaved, resetDownloads } =
  downloadsSlice.actions;

export default downloadsSlice.reducer;
