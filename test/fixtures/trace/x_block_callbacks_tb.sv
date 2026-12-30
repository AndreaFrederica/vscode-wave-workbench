// SPDX-License-Identifier: MPL-2.0
`timescale 1ps/1ps

module x_block_callbacks_tb;
  logic q;
  logic enable;
  if (1) begin : gen_regs
    logic enable;
    initial enable = 1;
    always_comb q = enable;
  end
  initial begin
    $fsdbDumpfile("trace.fsdb");
    $fsdbDumpvars(0, x_block_callbacks_tb, "+all");
    enable = 0;
    #2 $finish;
  end
endmodule
