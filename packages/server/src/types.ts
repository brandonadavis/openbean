import type { Comment, Invite, Media, MediaType, Person, Post, User } from "@openbean/shared";
import type { Backend } from "./backends/backend.ts";
import type { Copies } from "./copies.ts";
import type { Db } from "./db.ts";

export type { Comment, Invite, Media, MediaType, Person, Post, User };

export type Bindings = {
  db: Db;
  backend: Backend;
  /** Unset when the backend already keeps media on a disk of yours. */
  copies?: Copies;
  APP_ORIGIN: string;
  JWT_SECRET: string;
  BOOTSTRAP_ADMIN_EMAIL?: string;
  MAX_MEDIA_PER_POST?: string;
  MAX_UPLOAD_MB?: string;
};

/** `user` is set by the session middleware, which 401s every non-/api/auth route without one. */
export type AppEnv = { Bindings: Bindings; Variables: { user: User } };
