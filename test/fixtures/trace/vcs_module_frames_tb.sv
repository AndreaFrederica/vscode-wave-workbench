// SPDX-License-Identifier: MPL-2.0

`timescale 1ns/1ns

module vcs_module_frames_tb;
  int observation;

  task automatic inner(int value);
    int inner_local = 100 + value;
    #1 observation = inner_local;
  endtask

  task automatic outer(int seed);
    int outer_local = seed * 2;
    inner(outer_local + 1);
  endtask

  initial begin
    #1;
    fork
      outer(4);
      outer(9);
    join
    #20 $finish;
  end
endmodule
