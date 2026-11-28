// SPDX-License-Identifier: MPL-2.0
`timescale 1ns/1ns
module vcs_checkpoint_tb;
  int unsigned first_value;
  int unsigned second_value;
  logic [3:0] scheduled = 0;
  logic [3:0] observed = 0;

  initial begin
    #2 scheduled <= #3 4'ha;
    #2 first_value = $urandom();
    #2 second_value = $urandom();
    #4 $finish;
  end

  always @(scheduled) observed = scheduled;
endmodule
