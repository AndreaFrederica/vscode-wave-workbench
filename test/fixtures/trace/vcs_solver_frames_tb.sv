// SPDX-License-Identifier: MPL-2.0

`timescale 1ns/1ns
module vcs_solver_frames_tb;
  class item;
    rand int data;
    constraint valid { data inside {[2:100]}; }
    int origin;
    function new(int n);
      origin = n;
    endfunction
  endclass
  int result;
  task automatic inner(item obj);
    int local_value = obj.origin * 2;
    if (obj.origin == 9 && obj.randomize()) result = obj.data;
    #1 result = local_value;
  endtask
  task automatic outer(int seed);
    item incoming = new(seed);
    inner(incoming);
  endtask
  initial begin
    #1;
    fork
      outer(4);
      outer(9);
    join
    #4 $finish;
  end
endmodule
