// SPDX-License-Identifier: MPL-2.0
`timescale 1ns/1ns

class solver_undo_item;
  rand int unsigned value;
  constraint lower_limit { value > 10; }
  constraint upper_limit { value < 5; }
endclass

module vcs_solver_undo_tb;
  solver_undo_item item;
  initial begin
    item = new;
    #10;
    if (!item.randomize()) $display("randomization failed");
    #5 $finish;
  end
endmodule
