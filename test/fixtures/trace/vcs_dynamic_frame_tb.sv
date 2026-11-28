// SPDX-License-Identifier: MPL-2.0

`timescale 1ns/1ns

module vcs_dynamic_frame_tb;
  class item;
    int data;
    function new(int value);
      data = value;
    endfunction
  endclass

  item first, second;
  int observation;

  task automatic concurrent(item arg);
    item local_alias = arg;
    #1 observation = local_alias.data;
  endtask

  initial begin
    #1 first = new(4);
    second = new(9);
    fork
      concurrent(first);
      concurrent(second);
    join
    #20 $finish;
  end
endmodule
