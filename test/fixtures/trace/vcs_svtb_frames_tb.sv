// SPDX-License-Identifier: MPL-2.0

`timescale 1ns/1ns

module vcs_svtb_frames_tb;
  class item;
    int data;
    item child;
    function new(int value);
      data = value;
    endfunction
  endclass
  int observation;

  task automatic inner(item obj);
    int inner_local = obj.data + 100;
    #1 observation = inner_local;
  endtask

  task automatic outer(int seed);
    int outer_local = seed * 2;
    item local_alias = new(outer_local + 1);
    local_alias.child = new(outer_local + 2);
    inner(local_alias);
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
