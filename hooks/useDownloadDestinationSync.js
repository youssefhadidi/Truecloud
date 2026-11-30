/** @format */

'use client';

import { useCallback, useEffect, useRef } from 'react';
import { useDispatch, useSelector } from 'react-redux';
import { useQuery } from '@tanstack/react-query';
import axios from '@/lib/axiosConfig';
import { hydrateDestinationPath, markDestinationSaved } from '@/lib/redux/slices/downloadsSlice';

const ENDPOINT = '/api/account/download-destination';
// The field is a free-text input, so wait for typing to settle before saving.
const SAVE_DELAY_MS = 600;

/**
 * Keeps the downloads-page destination folder (Redux `downloads.destinationPath`)
 * in sync with the account. Loads the saved value once per session, then saves
 * every change after a short debounce. Mount it once per page — both
 * DestinationPickers read the same Redux value, so one sync covers them.
 */
export function useDownloadDestinationSync() {
  const dispatch = useDispatch();
  const { destinationPath, hydrated, savedPath } = useSelector((state) => state.downloads);

  const { data, isSuccess, isError } = useQuery({
    queryKey: ['account', 'downloadDestination'],
    queryFn: async () => (await axios.get(ENDPOINT)).data.path ?? '',
    enabled: !hydrated,
    staleTime: Infinity,
    refetchOnWindowFocus: false,
  });

  useEffect(() => {
    if (hydrated) return;
    if (isSuccess) dispatch(hydrateDestinationPath(data));
    // If loading failed for good, still allow saving, so the folder the user
    // picks now is stored. Only an explicit change is ever sent.
    else if (isError) dispatch(hydrateDestinationPath(''));
  }, [hydrated, isSuccess, isError, data, dispatch]);

  const save = useCallback(
    async (path) => {
      try {
        await axios.put(ENDPOINT, { path });
        dispatch(markDestinationSaved(path));
      } catch (err) {
        console.error('Failed to save download destination:', err);
      }
    },
    [dispatch],
  );

  // A change still waiting for its debounce, flushed if the page goes away first.
  const pendingRef = useRef(null);

  useEffect(() => {
    if (!hydrated || destinationPath === savedPath) {
      pendingRef.current = null;
      return undefined;
    }
    pendingRef.current = destinationPath;
    const timer = setTimeout(() => {
      pendingRef.current = null;
      save(destinationPath);
    }, SAVE_DELAY_MS);
    return () => clearTimeout(timer);
  }, [hydrated, destinationPath, savedPath, save]);

  // Navigating to another page in the app: send the pending change now.
  useEffect(
    () => () => {
      if (pendingRef.current !== null) save(pendingRef.current);
    },
    [save],
  );

  // Reload or tab close: an XHR would be cancelled, so use a keepalive fetch.
  useEffect(() => {
    const flush = () => {
      if (pendingRef.current === null) return;
      const path = pendingRef.current;
      pendingRef.current = null;
      try {
        fetch(ENDPOINT, {
          method: 'PUT',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ path }),
          keepalive: true,
        });
      } catch {}
    };
    window.addEventListener('pagehide', flush);
    return () => window.removeEventListener('pagehide', flush);
  }, []);
}
