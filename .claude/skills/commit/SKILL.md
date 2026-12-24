---
name: commit
description: Commit Rules
---

1. No need to ask permission for the git commands needed to write the message, add or commit.
   In one response, run `git status --short --branch`, `git diff HEAD --stat` and
   `git log -5 --format=%s`. Then, in one more response, read the diff only for files whose
   changes you have not already seen in this session, skipping lock files.

2. Generate a commit message that must start with a single line title no more than 60 characters
   long. This must be followed by a blank line. Then the more detailed explanations of the commit
   can be included using a bullet format where the bullet character must be a dash followed by a
   space then there can be multiple sentences per bullet. These bullet blocks must be no more than
   74 characters and each line must end in a hard newline. Do not add extra blank lines between
   bullets.

3. Stop and let me review the proposed commit messages before you commit it and present me with a
   proceed button.

4. When I acknowledge the commit message, stage and commit in one response, passing the message
   with `git commit -F -` and a heredoc. Do not push. Report the commit hash and title.

5. Do not use prefixes like "feat", "fix, etc., in commit titles. Just use a normal terse sentence.

6. Do not add AI as a co-author.

# IMPORTANT

Review all submitted code for personal information and secrets. For changes read in step 1,
check them as you read. For the rest, search all those files with one
`git grep --untracked -nIE` command for keys, tokens, passwords, email addresses, account
numbers and home directory paths. On any finding, abort the commit and list the file, line
number and actual text.
