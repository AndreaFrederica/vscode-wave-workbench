// SPDX-License-Identifier: MPL-2.0
`timescale 1ns/1ns

module tb;
  logic q = 0;

  initial begin
    if ($test$plusargs("glitch"))
      $fsdbDumpfile("native-glitch.fsdb");
    else
      $fsdbDumpfile("native-steady.fsdb");
    $fsdbDumpvars(0, tb);
    #5;
    if ($test$plusargs("glitch")) begin
      q = 1;
      q <= 0;
    end
    #5 $finish;
  end
endmodule
