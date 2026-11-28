// SPDX-License-Identifier: MPL-2.0

`timescale 1ns/1ns

module vcs_module_invocation_tb;
  int observation;

  task automatic worker(int value);
    int local_value = value;
    #1 observation = local_value;
  endtask

  initial begin
    #1;
    fork
      worker(4);
      worker(9);
    join
    #20 $finish;
  end
endmodule
