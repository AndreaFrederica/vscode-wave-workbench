// SPDX-License-Identifier: MPL-2.0

`timescale 1ns/1ns

module vcs_invocation_tb;
  class item;
    int data;
    function new(int value);
      data = value;
    endfunction
  endclass

  int observation;
  item first, second;

  task automatic worker(item arg);
    item local_alias = arg;
    #1 observation = local_alias.data;
  endtask

  initial begin
    if ($test$plusargs("extra_thread")) begin
      fork
        begin
          #1 observation = -1;
        end
        begin
          #1 observation = -2;
        end
      join
    end
    #1;
    first = new(4);
    second = new(9);
    fork
      worker(first);
      worker(second);
    join
    #20 $finish;
  end
endmodule
