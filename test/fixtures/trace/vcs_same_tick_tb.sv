// SPDX-License-Identifier: MPL-2.0
`timescale 1ns/1ns
module same_tick_tb;
  int observed;
  int marker;
  task automatic transfer(int value);
    observed = value;
  endtask
  initial begin
    $dumpfile("same-tick.vcd");
    $dumpvars(0, same_tick_tb);
    #5;
    repeat (3) begin
      transfer(42);
      marker += 1;
    end
    observed = 99;
    #1;
    marker += 1;
    #2 $finish;
  end
endmodule
