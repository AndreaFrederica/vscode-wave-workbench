// SPDX-License-Identifier: MPL-2.0
`timescale 1ns/1ns

package classes_pkg;
  class payload;
    logic [4:7] value;

    function new(int value);
      this.value = value;
    endfunction
  endclass
endpackage

module container_writer;
  import classes_pkg::*;
  payload queue[$];
  payload by_key[string];
  payload by_number[int];

  initial begin
    #2;
    queue.push_back(container_tb.watched);
    by_key["only.key|ref"] = queue[0];
    by_key["other"] = new(1);
    by_key["empty"] = null;
    by_number[-17] = queue[0];
    #2;
    by_key.delete();
    by_number.delete();
    queue[0].value = 7;
    queue[0].value = 8;
    #2;
    by_key["only.key|ref"] = queue[0];
    queue.delete();
    by_key["only.key|ref"].value = 10;
    by_key["only.key|ref"].value = 11;
    #2;
    by_key.delete("only.key|ref");
  end
endmodule

module local_writer;
  import classes_pkg::*;

  task automatic mutate;
    payload alias_in_frame;
    #7;
    alias_in_frame = container_tb.owner.by_key["only.key|ref"];
    #3;
    alias_in_frame.value = 12;
    alias_in_frame.value = 13;
    #2;
    alias_in_frame = null;
  endtask

  initial mutate();
endmodule

module container_tb;
  import classes_pkg::*;
  payload watched;
  container_writer owner();
  local_writer local_owner();

  initial begin
    watched = new(3);
    #3;
    watched = null;
    #2;
    watched = new(9);
    #10 $finish;
  end
endmodule
