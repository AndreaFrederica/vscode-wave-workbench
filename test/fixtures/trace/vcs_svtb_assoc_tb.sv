// SPDX-License-Identifier: MPL-2.0

`timescale 1ns/1ns
module vcs_svtb_assoc_tb;
  int sparse[int];
  int labels[string];
  class item;
    int slots[string];
    function new(int base);
      slots["alpha key"] = base;
      slots["brack]et"] = base + 1;
      slots["tag.$ {r}; end"] = base + 2;
    endfunction
  endclass
  task automatic worker(int base);
    item obj = new(base);
    int mark = 1;
    #1 mark++;
  endtask
  initial begin
    sparse[-19] = 101;
    sparse[2000000000] = 102;
    labels["alpha key"] = 21;
    labels["brack]et"] = 22;
    #1;
    fork
      worker(50);
      worker(99);
    join
    #2 $finish;
  end
endmodule
