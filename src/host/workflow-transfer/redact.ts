/**
 * Keep host paths out of what the browser reads.
 *
 * An import result is shown to the person, and the text of a Git failure or a filesystem error names the
 * directories it worked in (the profile, the scratch directory, the repository). None of that helps the person
 * and some of it reveals how the host is laid out, so an absolute path is replaced by its last segment, which
 * is what identifies the thing that failed (a file or branch name) without saying where it lives.
 */

/** A POSIX absolute path of at least two segments, or a Windows drive path, ending at whitespace or a quote. */
const ABSOLUTE_PATH = /(?:[A-Za-z]:[\\/]|\/)(?:[^\s'"`:;,()<>[\]{}\\/]+[\\/])+[^\s'"`:;,()<>[\]{}\\/]*/g;

/** The text with every absolute path reduced to its last segment, written as <...>/name. */
export function redactPaths(text: string): string {
  return text.replace(ABSOLUTE_PATH, match => {
    const last = match.split(/[\\/]/).filter(part => part !== '').pop();
    return last === undefined ? '<path>' : '<path>/' + last;
  });
}
