// SPDX-License-Identifier: MPL-2.0
`timescale 1ns/1ns
module objects_tb;
  class payload;
    int data;
    function new(int value);
      data = value;
    endfunction
  endclass

  class other_payload;
    int data;
    function new(int value);
      data = value;
    endfunction
  endclass

  class extended_payload extends payload;
    int detail;
    function new(int value);
      super.new(value);
      detail = value;
    endfunction
  endclass

  payload first, second, unallocated, polymorphic;
  extended_payload extended;
  other_payload unrelated;
  int stamp;
  initial begin
    #2 first = new(12);
    #1 unrelated = new(31);
    #2 second = new(23);
    #1 extended = new(33);
    polymorphic = extended;
    #2 first = null;
    #1 stamp = second.data;
    #10 $finish;
  end

  class token #(int Width = 1);
    bit [Width-1:0] data;
    function new(bit [Width-1:0] value);
      data = value;
    endfunction
  endclass

  token#(7) short_token;
  token#(11) long_token;
  initial begin
    #11 short_token = new(13);
    #1 long_token = new('h421);
    #1 inspect();
  end

  task automatic inspect;
    token#(11) local_token = long_token;
    automatic int stamp = 1;
    #2 stamp++;
    if (stamp == 2 && local_token.data == 0) $fatal;
  endtask

  class envelope;
    payload child;
    payload empty;
    string label_text;
    function new(payload item);
      child = item;
      label_text = "child with spaces";
    endfunction
  endclass

  envelope holder;
  initial #7 holder = new(second);
  initial #8 extended = null;

  if (1) begin : independent_scope
    payload another_reference;
    initial #8 another_reference = second;
  end
endmodule
