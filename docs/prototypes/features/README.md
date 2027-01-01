# One stylesheet per feature

Each new feature has its own stylesheet, so two agents never edit the same one. The PM writes it here, and the builder copies it byte for byte to `src/ui/styles/features/`.

- Every rule starts with a class named after the file: `.cache-` in `cache.css`. So the order the files load in doesn't matter, and no file can change another feature's look.
- `readout.css` still holds the styles from before stage 99 and the shared pieces. At most one build in a wave changes it.
