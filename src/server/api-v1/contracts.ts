import { z } from "zod";

/** Wire contracts for /api/v1. They mirror the types in src/lib/types.ts. */

export const TrackSchema = z.object({
  id: z.string().min(1),
  title: z.string(),
  artist: z.string(),
  artistId: z.string().optional(),
  album: z.string().optional(),
  artwork: z.string().nullable(),
  artworkLg: z.string().nullable(),
  duration: z.number(),
  streamUrl: z.string(),
  genre: z.string().optional(),
  mood: z.string().optional(),
  description: z.string().optional(),
  lyrics: z.string().optional(),
  playCount: z.number().optional(),
  kind: z.enum(["track", "radio"]),
  source: z.string().optional(),
  isrc: z.string().optional(),
  preview: z.boolean().optional(),
  explicit: z.boolean().optional(),
});
export type TrackDto = z.infer<typeof TrackSchema>;

export const PlaylistSchema = z.object({
  id: z.string().min(1),
  name: z.string(),
  description: z.string().optional(),
  artwork: z.string().nullable(),
  artworkLg: z.string().nullable(),
  trackCount: z.number(),
  isAlbum: z.boolean(),
  owner: z.string().optional(),
  ownerId: z.string().optional(),
  tracks: z.array(TrackSchema).optional(),
});
export type PlaylistDto = z.infer<typeof PlaylistSchema>;

export const LibrarySettingsSchema = z
  .object({
    autoplay: z.boolean(),
    volumeNormalization: z.boolean(),
    equalizerEnabled: z.boolean(),
    equalizerBands: z.array(z.number()),
    bassBoost: z.number(),
    equalizerPreset: z.string(),
    playbackRate: z.number(),
  })
  .partial();

/** Mirrors LibrarySnapshot in src/lib/library-service.ts. */
export const LibrarySnapshotSchema = z.object({
  playlists: z.array(
    z.object({
      id: z.string(),
      name: z.string(),
      description: z.string().nullable(),
      createdAt: z.number(),
      tracks: z.array(TrackSchema),
    }),
  ),
  likedTracks: z.array(TrackSchema),
  recentlyPlayed: z.array(TrackSchema),
  settings: LibrarySettingsSchema.nullable(),
});
export type LibrarySnapshotDto = z.infer<typeof LibrarySnapshotSchema>;

export const MeSchema = z.object({
  id: z.string(),
  name: z.string().nullable(),
  email: z.string().nullable(),
  image: z.string().nullable(),
});
export type MeDto = z.infer<typeof MeSchema>;
