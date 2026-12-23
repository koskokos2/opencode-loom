import { MAX_DIRECTORIES } from "../../server/limits"

/** The server reads at most this many folders per request and ignores the rest. */
export const folderBatches = (directories: string[]) =>
  Array.from({ length: Math.ceil(directories.length / MAX_DIRECTORIES) }, (_, index) =>
    directories.slice(index * MAX_DIRECTORIES, (index + 1) * MAX_DIRECTORIES),
  )
