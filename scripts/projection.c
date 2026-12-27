// Compile only when changing this kernel (see assets/MODEL.md). Each tile
// reuses a block of 16 weights across four tokens, with no per-dot JS calls.
typedef float lanes __attribute__((vector_size(16)));

__attribute__((export_name("project")))
void project(int rows, int in, int out, const float *x, const lanes *weights,
             const lanes *bias, lanes *y) {
    for (int col = 0; col < out / 4; col += 4) {
        for (int row = 0; row < rows; row += 4) {
            lanes sums[4][4];
            for (int i = 0; i < 4; i++)
                for (int j = 0; j < 4; j++)
                    sums[i][j] = bias[col + j];
            for (int k = 0; k < in; k++) {
                const lanes *w = weights + col * in + k * 4;
                for (int i = 0; i < 4; i++) {
                    float a = x[(row + i) * in + k];
                    for (int j = 0; j < 4; j++)
                        sums[i][j] += w[j] * a;
                }
            }
            for (int i = 0; i < 4; i++)
                for (int j = 0; j < 4; j++)
                    y[(row + i) * (out / 4) + col + j] = sums[i][j];
        }
    }
}
